import { createHash } from 'node:crypto';
import type {
  GithubAuthenticatedUser,
  GithubCommit,
  GithubIssue,
  GithubPullRequest,
  GithubRepository,
  GithubRepositorySlice,
  GithubSlice,
  GithubTreeEntry,
} from './github-gateway';
import type { SnapshotRepository } from './snapshot-repository';
import { computeLayoutMaps } from '../../shared/compute-layouts';
import type {
  CoverageClass,
  Entity,
  EntityType,
  RefreshProgress,
  RefreshResult,
  RefreshStage,
  Relationship,
  SnapshotV2,
} from '../../shared/contracts';
import { REFRESH_SCOPE_V1 } from '../../shared/refresh-scope';
import {
  assertSafeSnapshot,
  normalizeSafeText,
  normalizeSafeTimestamp,
} from '../../shared/safety';

export interface GithubGatewayLike {
  getAuthenticatedUser(signal: AbortSignal): Promise<GithubAuthenticatedUser>;
  listOwnedRepositories(signal: AbortSignal): Promise<GithubSlice<GithubRepository>>;
  getRepositorySlice(repository: GithubRepository, signal: AbortSignal): Promise<GithubRepositorySlice>;
}

export interface SnapshotRepositoryLike {
  loadCurrent(): Promise<SnapshotV2>;
  promote(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotV2>;
}

export interface RefreshDiagnostic {
  readonly stage: RefreshStage;
  readonly outcome: 'failed' | 'invalid' | 'timeout' | 'stale';
  readonly repositoryId?: string;
  readonly entityClass?: 'repositories' | 'artifacts' | 'commits' | 'issues' | 'pullRequests';
}

export interface RefreshOrchestratorOptions {
  readonly gateway: GithubGatewayLike;
  readonly snapshots: SnapshotRepositoryLike | SnapshotRepository;
  readonly now?: () => Date;
  readonly overallTimeoutMs?: number;
  readonly concurrency?: number;
  readonly onDiagnostic?: (diagnostic: RefreshDiagnostic) => void;
}

export interface RefreshOrchestratorApi {
  run(): Promise<RefreshResult>;
  cancel(): void;
  subscribe(handler: (progress: RefreshProgress) => void): () => void;
}

type CancellationReason = 'user' | 'timeout';
type RefreshClass = 'tree' | 'commits' | 'issues' | 'pullRequests';
type CoverageName = 'artifacts' | 'commits' | 'issues' | 'pullRequests';

interface ActiveRun {
  readonly networkController: AbortController;
  readonly promotionController: AbortController;
  reason?: CancellationReason;
  promise: Promise<RefreshResult>;
}

interface BuildState {
  snapshot: SnapshotV2;
  partial: boolean;
}

interface ConvertedSlice {
  readonly entities: Entity[];
  readonly relationships: Relationship[];
  readonly omitted: number;
}

const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}$/u;
const SHA = /^[a-f0-9]{7,64}$/iu;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;
const CLASS_TO_COVERAGE: Record<RefreshClass, CoverageName> = {
  tree: 'artifacts',
  commits: 'commits',
  issues: 'issues',
  pullRequests: 'pullRequests',
};
const CLASS_TO_ENTITY_TYPES: Record<RefreshClass, readonly EntityType[]> = {
  tree: ['module', 'artifact', 'file'],
  commits: ['commit'],
  issues: ['issue'],
  pullRequests: ['pullRequest'],
};
const CLASS_TO_BUCKET_STATE: Partial<Record<RefreshClass, string>> = {
  commits: 'commit',
  issues: 'issue',
  pullRequests: 'pr',
};

function cloneSnapshot(snapshot: SnapshotV2): SnapshotV2 {
  return JSON.parse(JSON.stringify(snapshot)) as SnapshotV2;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function safeText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const normalized = normalizeSafeText(value.trim(), maximum);
    return normalized.length === 0 ? undefined : normalized;
  } catch {
    return undefined;
  }
}

function safeTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !ISO_TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value))) {
    return undefined;
  }
  try {
    return normalizeSafeTimestamp(value, 40);
  } catch {
    return undefined;
  }
}

function sourceReference(identity: string): string {
  return opaqueId('source', identity);
}

function relationshipId(type: Relationship['type'], source: string, target: string): string {
  return opaqueId('relationship', JSON.stringify([type, source, target]));
}

function opaqueId(type: string, identity: string): string {
  if (!/^[a-z][A-Za-z0-9]*$/u.test(type)) throw new TypeError('opaque id type is invalid');
  const digest = createHash('sha256').update(identity, 'utf8').digest('hex').slice(0, 20);
  return `${type}:${digest}`;
}

function addRelationship(snapshot: SnapshotV2, relationship: Omit<Relationship, 'id' | 'sourceRef'>): void {
  if (snapshot.relationships.some((candidate) => (
    candidate.type === relationship.type
    && candidate.source === relationship.source
    && candidate.target === relationship.target
  ))) return;
  const identity = JSON.stringify([relationship.type, relationship.source, relationship.target]);
  snapshot.relationships.push({
    ...relationship,
    id: relationshipId(relationship.type, relationship.source, relationship.target),
    sourceRef: sourceReference(identity),
  });
}

function removeEntities(snapshot: SnapshotV2, predicate: (entity: Entity) => boolean): void {
  const removed = new Set(snapshot.entities.filter(predicate).map((entity) => entity.id));
  if (removed.size === 0) return;
  snapshot.entities = snapshot.entities.filter((entity) => !removed.has(entity.id));
  snapshot.relationships = snapshot.relationships.filter((relationship) => (
    !removed.has(relationship.source) && !removed.has(relationship.target)
  ));
}

function repositoryEntity(snapshot: SnapshotV2, name: string): Entity | undefined {
  const lower = name.toLowerCase();
  return snapshot.entities.find((entity) => (
    entity.type === 'repository' && entity.label.toLowerCase() === lower
  ));
}

function coverageLoaded(snapshot: SnapshotV2, repositoryId: string, coverageName: CoverageName): number {
  const types: Record<CoverageName, readonly EntityType[]> = {
    artifacts: ['module', 'artifact', 'file'],
    commits: ['commit'],
    issues: ['issue'],
    pullRequests: ['pullRequest'],
  };
  return snapshot.entities.filter((entity) => (
    entity.repositoryId === repositoryId && types[coverageName].includes(entity.type)
  )).length;
}

function staleCoverage(
  snapshot: SnapshotV2,
  repositoryName: string,
  repositoryId: string,
  coverageName: CoverageName,
  timedOut: boolean,
): void {
  const key = `${repositoryName}:${coverageName}`;
  const previous = snapshot.coverage[key];
  snapshot.coverage[key] = {
    retrieval: previous === undefined && timedOut ? 'partial' : 'stale',
    safety: previous?.safety ?? 'clean',
    loaded: previous?.loaded ?? coverageLoaded(snapshot, repositoryId, coverageName),
    omitted: previous?.omitted ?? 0,
    note: timedOut
      ? 'The overall refresh timeout ended this class; last-known-good data was retained.'
      : 'A refresh request failed; last-known-good data was retained.',
  };
}

function isValidRepository(value: GithubRepository): boolean {
  const name = safeText(value?.name, 100);
  return name !== undefined
    && REPOSITORY_NAME.test(name)
    && name !== '.'
    && name !== '..'
    && value.owner === 'fatalatra'
    && Number.isSafeInteger(value.id)
    && value.id > 0
    && Number.isSafeInteger(value.safetyOmitted)
    && value.safetyOmitted >= 0
    && value.safetyOmitted < Number.MAX_SAFE_INTEGER;
}

function isValidSlice<T>(value: GithubSlice<T>): boolean {
  return value !== null
    && typeof value === 'object'
    && Array.isArray(value.items)
    && (value.retrieval === 'complete' || value.retrieval === 'partial' || value.retrieval === 'failed')
    && Number.isSafeInteger(value.omitted)
    && value.omitted >= 0;
}

function eventBucketLabel(className: RefreshClass, month: string, count: number): string {
  if (className === 'commits') return `${month} · ${count} commits`;
  if (className === 'issues') return `${month} · ${count} issues`;
  return `${month} · ${count} pull requests`;
}

export class RefreshOrchestrator implements RefreshOrchestratorApi {
  private readonly gateway: GithubGatewayLike;
  private readonly snapshots: SnapshotRepositoryLike;
  private readonly now: () => Date;
  private readonly overallTimeoutMs: number;
  private readonly concurrency: number;
  private readonly onDiagnostic?: (diagnostic: RefreshDiagnostic) => void;
  private readonly subscribers = new Set<(progress: RefreshProgress) => void>();
  private active: ActiveRun | undefined;

  constructor(options: RefreshOrchestratorOptions) {
    this.gateway = options.gateway;
    this.snapshots = options.snapshots;
    this.now = options.now ?? (() => new Date());
    this.overallTimeoutMs = options.overallTimeoutMs ?? REFRESH_SCOPE_V1.overallTimeoutMs;
    this.concurrency = options.concurrency ?? REFRESH_SCOPE_V1.concurrency;
    this.onDiagnostic = options.onDiagnostic;
    if (!Number.isSafeInteger(this.overallTimeoutMs) || this.overallTimeoutMs <= 0) {
      throw new TypeError('overallTimeoutMs must be a positive safe integer');
    }
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 3) {
      throw new TypeError('refresh concurrency must be between one and three');
    }
  }

  run(): Promise<RefreshResult> {
    if (this.active) return this.active.promise;
    const state: ActiveRun = {
      networkController: new AbortController(),
      promotionController: new AbortController(),
      promise: Promise.resolve(undefined as never),
    };
    const promise = this.execute(state).finally(() => {
      if (this.active === state) this.active = undefined;
    });
    state.promise = promise;
    this.active = state;
    return promise;
  }

  cancel(): void {
    const active = this.active;
    if (!active) return;
    active.reason = 'user';
    active.networkController.abort();
    active.promotionController.abort();
  }

  subscribe(handler: (progress: RefreshProgress) => void): () => void {
    if (typeof handler !== 'function') throw new TypeError('progress handler must be a function');
    this.subscribers.add(handler);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.subscribers.delete(handler);
    };
  }

  private async execute(active: ActiveRun): Promise<RefreshResult> {
    const timer = setTimeout(() => {
      if (active.reason !== 'user') active.reason = 'timeout';
      active.networkController.abort();
    }, this.overallTimeoutMs);
    let current: SnapshotV2;
    try {
      current = await this.snapshots.loadCurrent();
    } catch {
      clearTimeout(timer);
      throw new Error('no valid snapshot is available');
    }

    try {
      if (this.userCancelled(active)) return this.cancelled(current);
      this.emit({ stage: 'auth', completed: 0, total: 1 });
      try {
        const user = await this.gateway.getAuthenticatedUser(active.networkController.signal);
        if (user.login !== 'fatalatra') throw new Error('authenticated owner mismatch');
      } catch (error) {
        if (this.userCancelled(active)) return this.cancelled(current);
        this.diagnostic('auth', active.reason === 'timeout' ? 'timeout' : 'failed');
        return { status: 'partial', snapshot: current };
      }
      if (this.userCancelled(active)) return this.cancelled(current);
      this.emit({ stage: 'auth', completed: 1, total: 1 });

      this.emit({ stage: 'repositories', completed: 0, total: 1 });
      let repositories: GithubSlice<GithubRepository>;
      try {
        repositories = await this.gateway.listOwnedRepositories(active.networkController.signal);
      } catch {
        if (this.userCancelled(active)) return this.cancelled(current);
        this.diagnostic('repositories', active.reason === 'timeout' ? 'timeout' : 'failed');
        return { status: 'partial', snapshot: current };
      }
      if (this.userCancelled(active)) return this.cancelled(current);
      if (!isValidSlice(repositories)
        || repositories.retrieval === 'failed'
        || repositories.items.some((repository) => !isValidRepository(repository))) {
        this.diagnostic('repositories', 'invalid');
        return { status: 'partial', snapshot: current };
      }
      const repositoryNames = repositories.items.map((repository) => repository.name.toLowerCase());
      if (new Set(repositoryNames).size !== repositoryNames.length) {
        this.diagnostic('repositories', 'invalid');
        return { status: 'partial', snapshot: current };
      }
      this.emit({ stage: 'repositories', completed: 1, total: 1 });

      const build: BuildState = {
        snapshot: cloneSnapshot(current),
        partial: repositories.retrieval === 'partial',
      };
      this.prepareRepositorySet(build.snapshot, repositories);
      const completed = new Set<string>();
      let cursor = 0;
      let progress = 0;
      const total = repositories.items.length;
      const workers = Array.from(
        { length: Math.min(this.concurrency, Math.max(total, 1)) },
        async () => {
          while (cursor < total && active.reason !== 'user' && active.reason !== 'timeout') {
            const index = cursor;
            cursor += 1;
            const repository = repositories.items[index];
            const entity = repositoryEntity(build.snapshot, repository.name);
            if (!entity) {
              build.partial = true;
              continue;
            }
            try {
              const slice = await this.gateway.getRepositorySlice(repository, active.networkController.signal);
              if (!this.validRepositorySlice(slice, repository.name)) {
                throw new Error('invalid repository slice');
              }
              this.upsertRepository(build.snapshot, slice.repository, repositories.retrieval);
              this.applyClass(build, entity, repository.name, 'tree', slice.tree);
              this.applyClass(build, entity, repository.name, 'commits', slice.commits);
              this.applyClass(build, entity, repository.name, 'issues', slice.issues);
              this.applyClass(build, entity, repository.name, 'pullRequests', slice.pullRequests);
            } catch (error) {
              if (active.reason === 'user' && isAbortError(error)) break;
              build.partial = true;
              const timedOut = active.reason === 'timeout' && isAbortError(error);
              this.markRepositoryStale(build.snapshot, repository.name, entity.id, timedOut);
              this.diagnostic('metadata', timedOut ? 'timeout' : 'stale', entity.id);
            } finally {
              if (active.reason !== 'user') {
                completed.add(repository.name.toLowerCase());
                progress += 1;
                this.emit({ stage: 'metadata', completed: progress, total, repositoryId: entity.id });
                if (!this.userCancelled(active)) {
                  this.emit({ stage: 'trees', completed: progress, total, repositoryId: entity.id });
                }
                if (!this.userCancelled(active)) {
                  this.emit({ stage: 'activity', completed: progress, total, repositoryId: entity.id });
                }
              }
            }
          }
        },
      );
      await Promise.all(workers);
      if (this.userCancelled(active)) return this.cancelled(current);

      if (active.reason === 'timeout') {
        build.partial = true;
        for (const repository of repositories.items) {
          if (completed.has(repository.name.toLowerCase())) continue;
          const entity = repositoryEntity(build.snapshot, repository.name);
          if (!entity) continue;
          this.markRepositoryStale(build.snapshot, repository.name, entity.id, true);
          this.diagnostic('metadata', 'timeout', entity.id);
        }
      }

      this.refreshActivityCoverage(build.snapshot, repositories.items);
      build.snapshot.generatedAt = this.now().toISOString();
      if (this.userCancelled(active)) return this.cancelled(current);
      this.emit({ stage: 'sanitize', completed: 0, total: 1 });
      if (this.userCancelled(active)) return this.cancelled(current);
      // Every gateway field has already passed its field-specific allowlist.
      // The executable whole-snapshot gate runs once layouts cover the new IDs.
      this.emit({ stage: 'sanitize', completed: 1, total: 1 });

      if (this.userCancelled(active)) return this.cancelled(current);
      this.emit({ stage: 'layouts', completed: 0, total: 1 });
      if (this.userCancelled(active)) return this.cancelled(current);
      try {
        build.snapshot.layouts = computeLayoutMaps(build.snapshot.entities, build.snapshot.relationships);
        assertSafeSnapshot(build.snapshot);
      } catch {
        this.diagnostic('layouts', 'invalid');
        return { status: 'partial', snapshot: current };
      }
      this.emit({ stage: 'layouts', completed: 1, total: 1 });

      if (this.userCancelled(active)) return this.cancelled(current);
      this.emit({ stage: 'promote', completed: 0, total: 1 });
      try {
        const promoted = await this.snapshots.promote(
          build.snapshot,
          active.promotionController.signal,
        );
        if (this.userCancelled(active)) return this.cancelled(current);
        this.emit({ stage: 'promote', completed: 1, total: 1 });
        return { status: build.partial ? 'partial' : 'complete', snapshot: promoted };
      } catch (error) {
        if (this.userCancelled(active) || isAbortError(error)) return this.cancelled(current);
        this.diagnostic('promote', 'failed');
        return { status: 'partial', snapshot: current };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private prepareRepositorySet(snapshot: SnapshotV2, repositories: GithubSlice<GithubRepository>): void {
    const listed = new Set(repositories.items.map((repository) => repository.name.toLowerCase()));
    if (repositories.retrieval === 'complete') {
      const removedRepositories = new Set(snapshot.entities.filter((entity) => (
        entity.type === 'repository' && !listed.has(entity.label.toLowerCase())
      )).map((entity) => entity.id));
      removeEntities(snapshot, (entity) => (
        removedRepositories.has(entity.id)
        || (entity.repositoryId !== undefined && removedRepositories.has(entity.repositoryId))
      ));
      for (const key of Object.keys(snapshot.coverage)) {
        const separator = key.lastIndexOf(':');
        const name = separator < 0 ? key : key.slice(0, separator);
        if (!listed.has(name.toLowerCase())) delete snapshot.coverage[key];
      }
    } else {
      const retainedUnlisted = snapshot.entities.filter((entity) => (
        entity.type === 'repository' && !listed.has(entity.label.toLowerCase())
      ));
      for (const repository of retainedUnlisted) {
        const repositoryKey = `${repository.label}:repositories`;
        const priorRepository = snapshot.coverage[repositoryKey];
        snapshot.coverage[repositoryKey] = {
          retrieval: 'stale',
          safety: priorRepository?.safety ?? 'clean',
          loaded: priorRepository?.loaded ?? 1,
          omitted: priorRepository?.omitted ?? 0,
          note: 'Repository enumeration was partial; last-known-good metadata was retained.',
        };
        this.markRepositoryStale(snapshot, repository.label, repository.id, false);
        const activityKey = `${repository.label}:activityBuckets`;
        const priorActivity = snapshot.coverage[activityKey];
        snapshot.coverage[activityKey] = {
          retrieval: 'stale',
          safety: priorActivity?.safety ?? 'clean',
          loaded: priorActivity?.loaded ?? snapshot.entities.filter((entity) => (
            entity.type === 'activityBucket' && entity.repositoryId === repository.id
          )).length,
          omitted: priorActivity?.omitted ?? 0,
          note: 'Repository enumeration was partial; last-known-good activity was retained.',
        };
        this.diagnostic('repositories', 'stale', repository.id, 'repositories');
      }
    }
    for (const repository of repositories.items) {
      this.upsertRepository(snapshot, repository, repositories.retrieval);
    }
  }

  private upsertRepository(
    snapshot: SnapshotV2,
    repository: GithubRepository,
    listingRetrieval: GithubSlice<unknown>['retrieval'],
  ): Entity {
    const name = safeText(repository.name, 100);
    if (!name || !REPOSITORY_NAME.test(name)) throw new Error('invalid repository identity');
    let entity = repositoryEntity(snapshot, name);
    let domainId = entity?.domainId;
    if (!domainId) {
      let domain = snapshot.entities.find((candidate) => (
        candidate.type === 'domain' && candidate.label === 'Unsorted'
      ));
      if (!domain) {
        domain = {
          id: opaqueId('domain', 'Unsorted'),
          type: 'domain',
          label: 'Unsorted',
          confidence: 'inferred',
          sourceRef: sourceReference('domain:Unsorted'),
        };
        snapshot.entities.push(domain);
        const owner = snapshot.entities.find((candidate) => candidate.type === 'owner');
        if (!owner) throw new Error('snapshot owner is missing');
        addRelationship(snapshot, {
          source: owner.id,
          target: domain.id,
          type: 'contains',
          confidence: 'inferred',
        });
      }
      domainId = domain.id;
    }
    const summary = safeText(repository.description, 280);
    const localSafetyOmitted = repository.description !== undefined && summary === undefined ? 1 : 0;
    const safetyOmitted = repository.safetyOmitted + localSafetyOmitted;
    const state = safeText(repository.visibility, 32);
    const timestamp = safeTimestamp(repository.updatedAt);
    const id = entity?.id ?? opaqueId('repository', `fatalatra/${name.toLowerCase()}`);
    const sourceRef = sourceReference(`github:repository:${repository.id}`);
    const updated: Entity = {
      id,
      type: 'repository',
      label: name,
      confidence: 'confirmed',
      sourceRef,
      domainId,
      url: `https://github.com/fatalatra/${encodeURIComponent(name)}`,
      ...(summary === undefined ? {} : { summary }),
      ...(state === undefined ? {} : { state }),
      ...(timestamp === undefined ? {} : { timestamp }),
    };
    if (entity) {
      const index = snapshot.entities.findIndex((candidate) => candidate.id === entity!.id);
      snapshot.entities[index] = updated;
    } else {
      snapshot.entities.push(updated);
      addRelationship(snapshot, {
        source: domainId,
        target: id,
        type: 'contains',
        confidence: 'confirmed',
      });
    }
    snapshot.coverage[`${name}:repositories`] = {
      retrieval: listingRetrieval === 'partial' ? 'partial' : 'complete',
      safety: safetyOmitted > 0 ? 'filtered' : 'clean',
      loaded: 1,
      omitted: safetyOmitted,
      note: listingRetrieval === 'partial'
        ? 'Repository enumeration reached its bounded cap.'
        : 'Repository metadata refreshed from the bounded read-only source.',
    };
    entity = updated;
    return entity;
  }

  private validRepositorySlice(slice: GithubRepositorySlice, expectedName: string): boolean {
    return slice !== null
      && typeof slice === 'object'
      && isValidRepository(slice.repository)
      && slice.repository.name.toLowerCase() === expectedName.toLowerCase()
      && isValidSlice(slice.tree)
      && isValidSlice(slice.commits)
      && isValidSlice(slice.issues)
      && isValidSlice(slice.pullRequests);
  }

  private applyClass<T>(
    build: BuildState,
    repository: Entity,
    repositoryName: string,
    className: RefreshClass,
    slice: GithubSlice<T>,
  ): void {
    const coverageName = CLASS_TO_COVERAGE[className];
    if (slice.retrieval === 'failed') {
      build.partial = true;
      staleCoverage(build.snapshot, repositoryName, repository.id, coverageName, false);
      this.diagnostic(
        className === 'tree' ? 'trees' : 'activity',
        'stale',
        repository.id,
        coverageName,
      );
      return;
    }
    if (slice.retrieval === 'partial') build.partial = true;

    const bucketState = CLASS_TO_BUCKET_STATE[className];
    removeEntities(build.snapshot, (entity) => (
      entity.repositoryId === repository.id
      && (
        CLASS_TO_ENTITY_TYPES[className].includes(entity.type)
        || (entity.type === 'activityBucket' && entity.state === bucketState)
      )
    ));

    const converted = this.convertSlice(repository, repositoryName, className, slice.items);
    build.snapshot.entities.push(...converted.entities);
    build.snapshot.relationships.push(...converted.relationships);
    const omitted = slice.omitted + converted.omitted;
    build.snapshot.coverage[`${repositoryName}:${coverageName}`] = {
      retrieval: slice.retrieval,
      safety: omitted > 0 ? 'filtered' : 'clean',
      loaded: converted.entities.filter((entity) => entity.type !== 'activityBucket').length,
      omitted,
      note: slice.retrieval === 'partial'
        ? 'The bounded source reported a cap, truncation, or response overflow.'
        : 'The entity class refreshed from the bounded read-only source.',
    };
  }

  private convertSlice<T>(
    repository: Entity,
    repositoryName: string,
    className: RefreshClass,
    values: readonly T[],
  ): ConvertedSlice {
    const entities: Entity[] = [];
    let omitted = 0;
    for (const value of values) {
      const converted = className === 'tree'
        ? this.convertTree(repository, repositoryName, value as GithubTreeEntry)
        : className === 'commits'
          ? this.convertCommit(repository, repositoryName, value as GithubCommit)
          : this.convertIssue(
            repository,
            repositoryName,
            value as GithubIssue | GithubPullRequest,
            className === 'pullRequests',
          );
      if (converted === undefined) omitted += 1;
      else {
        if (className === 'commits' && converted.url === undefined) omitted += 1;
        if ((className === 'issues' || className === 'pullRequests') && converted.url === undefined) {
          omitted += 1;
        }
        if ((className === 'issues' || className === 'pullRequests')
          && typeof (value as GithubIssue).state === 'string'
          && converted.state === undefined) {
          omitted += 1;
        }
        entities.push(converted);
      }
    }

    if (className !== 'tree') entities.push(...this.makeActivityBuckets(repository, className, entities));
    const relationships = entities.map((entity): Relationship => {
      const type: Relationship['type'] = className === 'tree' ? 'contains' : 'activityOf';
      const source = className === 'tree' ? repository.id : entity.id;
      const target = className === 'tree' ? entity.id : repository.id;
      const identity = JSON.stringify([type, source, target]);
      return {
        id: relationshipId(type, source, target),
        source,
        target,
        type,
        confidence: 'confirmed',
        sourceRef: sourceReference(identity),
      };
    });
    return { entities, relationships, omitted };
  }

  private convertTree(
    repository: Entity,
    repositoryName: string,
    value: GithubTreeEntry,
  ): Entity | undefined {
    const path = safeText(value?.path, 512);
    const sha = typeof value?.sha === 'string' && SHA.test(value.sha) ? value.sha.toLowerCase() : undefined;
    if (!path || !sha || !['blob', 'tree', 'commit'].includes(value.type)) return undefined;
    const type: EntityType = value.type === 'blob' ? 'file' : value.type === 'tree' ? 'module' : 'artifact';
    const label = safeText(path.split('/').at(-1), 160);
    if (!label) return undefined;
    const identity = `${repositoryName}:${value.type}:${path}`;
    return {
      id: opaqueId(type, identity),
      type,
      label,
      confidence: 'confirmed',
      sourceRef: sourceReference(`github:tree:${identity}`),
      repositoryId: repository.id,
      domainId: repository.domainId!,
      path,
      sha,
      state: value.type,
      ...(Number.isSafeInteger(value.size) && value.size! >= 0 ? { sizeMetric: value.size } : {}),
    };
  }

  private convertCommit(
    repository: Entity,
    repositoryName: string,
    value: GithubCommit,
  ): Entity | undefined {
    const sha = typeof value?.sha === 'string' && SHA.test(value.sha) ? value.sha.toLowerCase() : undefined;
    const title = safeText(value?.title, 160);
    const timestamp = safeTimestamp(value?.timestamp);
    if (!sha || !title || !timestamp) return undefined;
    const identity = `${repositoryName}:commit:${sha}`;
    const url = safeText(
      `https://github.com/fatalatra/${encodeURIComponent(repositoryName)}/commit/${sha}`,
      420,
    );
    return {
      id: opaqueId('commit', identity),
      type: 'commit',
      label: title,
      confidence: 'confirmed',
      sourceRef: sourceReference(`github:commit:${identity}`),
      repositoryId: repository.id,
      domainId: repository.domainId!,
      sha,
      timestamp,
      ...(url === undefined ? {} : { url }),
    };
  }

  private convertIssue(
    repository: Entity,
    repositoryName: string,
    value: GithubIssue | GithubPullRequest,
    pullRequest: boolean,
  ): Entity | undefined {
    const title = safeText(value?.title, 160);
    const state = safeText(value?.state, 32);
    const timestamp = safeTimestamp(value?.updatedAt);
    if (!Number.isSafeInteger(value?.number) || value.number <= 0 || !title || !timestamp) {
      return undefined;
    }
    const type: EntityType = pullRequest ? 'pullRequest' : 'issue';
    const identity = `${repositoryName}:${type}:${value.number}`;
    const url = safeText(
      `https://github.com/fatalatra/${encodeURIComponent(repositoryName)}/${pullRequest ? 'pull' : 'issues'}/${value.number}`,
      420,
    );
    return {
      id: opaqueId(type, identity),
      type,
      label: title,
      confidence: 'confirmed',
      sourceRef: sourceReference(`github:${type}:${identity}`),
      repositoryId: repository.id,
      domainId: repository.domainId!,
      number: value.number,
      timestamp,
      ...(state === undefined ? {} : { state }),
      ...(url === undefined ? {} : { url }),
    };
  }

  private makeActivityBuckets(
    repository: Entity,
    className: RefreshClass,
    events: readonly Entity[],
  ): Entity[] {
    const state = CLASS_TO_BUCKET_STATE[className];
    if (!state) return [];
    const byMonth = new Map<string, Entity[]>();
    for (const event of events) {
      if (!event.timestamp) continue;
      const month = event.timestamp.slice(0, 7);
      const values = byMonth.get(month) ?? [];
      values.push(event);
      byMonth.set(month, values);
    }
    return [...byMonth.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([month, values]) => {
      const timestamps = values.map((value) => value.timestamp!).sort();
      const identity = `${repository.id}:${className}:${month}`;
      return {
        id: opaqueId('activityBucket', identity),
        type: 'activityBucket',
        label: eventBucketLabel(className, month, values.length),
        confidence: 'confirmed',
        sourceRef: sourceReference(`github:activity:${identity}`),
        repositoryId: repository.id,
        domainId: repository.domainId!,
        state,
        timestamp: timestamps.at(-1)!,
        evidenceRefs: values.map((value) => value.id).sort(),
      };
    });
  }

  private markRepositoryStale(
    snapshot: SnapshotV2,
    repositoryName: string,
    repositoryId: string,
    timedOut: boolean,
  ): void {
    for (const coverageName of ['artifacts', 'commits', 'issues', 'pullRequests'] as const) {
      staleCoverage(snapshot, repositoryName, repositoryId, coverageName, timedOut);
    }
  }

  private refreshActivityCoverage(snapshot: SnapshotV2, repositories: readonly GithubRepository[]): void {
    for (const value of repositories) {
      const repository = repositoryEntity(snapshot, value.name);
      if (!repository) continue;
      const buckets = snapshot.entities.filter((entity) => (
        entity.type === 'activityBucket' && entity.repositoryId === repository.id
      ));
      const eventCoverages = ['commits', 'issues', 'pullRequests']
        .map((name) => snapshot.coverage[`${value.name}:${name}`])
        .filter((item): item is CoverageClass => item !== undefined);
      const retrieval = eventCoverages.some((item) => item.retrieval === 'stale')
        ? 'stale'
        : eventCoverages.some((item) => item.retrieval === 'partial')
          ? 'partial'
          : 'complete';
      snapshot.coverage[`${value.name}:activityBuckets`] = {
        retrieval,
        safety: eventCoverages.some((item) => item.safety === 'filtered') ? 'filtered' : 'clean',
        loaded: buckets.length,
        omitted: 0,
        note: 'Activity aggregates reflect the retained safe event slices.',
      };
    }
  }

  private emit(progress: RefreshProgress): void {
    const value = Object.freeze({ ...progress });
    for (const subscriber of [...this.subscribers]) {
      try {
        subscriber(value);
      } catch {
        // Progress observers cannot alter refresh behavior.
      }
    }
  }

  private diagnostic(
    stage: RefreshStage,
    outcome: RefreshDiagnostic['outcome'],
    repositoryId?: string,
    entityClass?: RefreshDiagnostic['entityClass'],
  ): void {
    if (!this.onDiagnostic) return;
    const diagnostic: RefreshDiagnostic = Object.freeze({
      stage,
      outcome,
      ...(repositoryId === undefined ? {} : { repositoryId }),
      ...(entityClass === undefined ? {} : { entityClass }),
    });
    try {
      this.onDiagnostic(diagnostic);
    } catch {
      // Diagnostics are metadata-only observers and cannot alter refresh behavior.
    }
  }

  private userCancelled(active: ActiveRun): boolean {
    return active.reason === 'user';
  }

  private cancelled(snapshot: SnapshotV2): RefreshResult {
    return { status: 'cancelled', snapshot };
  }
}
