import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import baselineJson from '../../resources/baseline-v2.json';
import {
  SnapshotRepository,
  type SnapshotRepositoryStep,
} from '../../src/main/services/snapshot-repository';
import {
  RefreshOrchestrator,
  type GithubGatewayLike,
  type RefreshDiagnostic,
} from '../../src/main/services/refresh-orchestrator';
import type {
  GithubAuthenticatedUser,
  GithubCommit,
  GithubIssue,
  GithubPullRequest,
  GithubRepository,
  GithubRepositorySlice,
  GithubSlice,
  GithubSliceRetrieval,
  GithubTreeEntry,
} from '../../src/main/services/github-gateway';
import { assertSafeSnapshot } from '../../src/shared/safety';
import type { SnapshotV2 } from '../../src/shared/contracts';

const baseline = baselineJson as SnapshotV2;
const FIXED_NOW = '2026-07-11T12:00:00.000Z';

function cloneSnapshot(value: SnapshotV2): SnapshotV2 {
  return JSON.parse(JSON.stringify(value)) as SnapshotV2;
}

export function snapshotAt(generatedAt: string): SnapshotV2 {
  const snapshot = cloneSnapshot(baseline);
  snapshot.generatedAt = generatedAt;
  return snapshot;
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function shaFor(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 40);
}

function frozenSlice<T>(
  items: readonly T[],
  retrieval: GithubSliceRetrieval = 'complete',
  omitted = 0,
): GithubSlice<T> {
  return Object.freeze({
    items: Object.freeze([...items]),
    retrieval,
    omitted,
  });
}

function repositoryFromName(name: string, index: number): GithubRepository {
  return Object.freeze({
    id: 10_000 + index,
    name,
    owner: 'fatalatra',
    visibility: 'private',
    defaultBranch: 'main',
    language: 'TypeScript',
    topics: Object.freeze(['memory']),
    description: `Safe refreshed metadata for ${name}`,
    safetyOmitted: 0,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: FIXED_NOW,
    pushedAt: FIXED_NOW,
    url: `https://github.com/fatalatra/${encodeURIComponent(name)}`,
  });
}

type SliceClass = 'tree' | 'commits' | 'issues' | 'pullRequests';

interface SliceConfiguration {
  retrieval: GithubSliceRetrieval;
  omitted: number;
}

interface RepositoryConfiguration {
  readonly classes: Record<SliceClass, SliceConfiguration>;
  hold: boolean;
  released: boolean;
  throwMessage?: string;
  unsafeCommitTitle?: string;
  commitSha?: string;
  issueNumber?: number;
}

function defaultConfiguration(): RepositoryConfiguration {
  return {
    classes: {
      tree: { retrieval: 'complete', omitted: 0 },
      commits: { retrieval: 'complete', omitted: 0 },
      issues: { retrieval: 'complete', omitted: 0 },
      pullRequests: { retrieval: 'complete', omitted: 0 },
    },
    hold: false,
    released: false,
  };
}

export class FakeRefreshGateway implements GithubGatewayLike {
  readonly calls = {
    auth: 0,
    repositories: 0,
    slices: [] as string[],
  };

  private readonly repositories: GithubRepository[];
  private readonly configuration = new Map<string, RepositoryConfiguration>();
  private duplicateRepository = false;
  private repositoryListRetrieval: GithubSliceRetrieval = 'complete';
  private readonly omittedRepositories = new Set<string>();
  private authErrorMessage: string | undefined;

  constructor() {
    this.repositories = baseline.entities
      .filter((entity) => entity.type === 'repository')
      .map((entity, index) => repositoryFromName(entity.label, index));
    for (const repository of this.repositories) {
      this.configuration.set(repository.name, defaultConfiguration());
    }
  }

  failRepository(name: string): void {
    for (const className of ['tree', 'commits', 'issues', 'pullRequests'] as const) {
      this.failClass(name, className);
    }
  }

  failClass(name: string, className: SliceClass): void {
    this.configFor(name).classes[className].retrieval = 'failed';
  }

  partialClass(name: string, className: SliceClass, omitted = 0): void {
    const value = this.configFor(name).classes[className];
    value.retrieval = 'partial';
    value.omitted = omitted;
  }

  holdRepository(name: string): void {
    this.configFor(name).hold = true;
  }

  releaseRepository(name: string): void {
    this.configFor(name).released = true;
  }

  throwRepository(name: string, rawMessage: string): void {
    this.configFor(name).throwMessage = rawMessage;
  }

  useUnsafeCommit(name: string, title: string): void {
    this.configFor(name).unsafeCommitTitle = title;
  }

  useCommitSha(name: string, sha: string): void {
    this.configFor(name).commitSha = sha;
  }

  useIssueNumber(name: string, number: number): void {
    this.configFor(name).issueNumber = number;
  }

  useRepositorySafetyOmissions(name: string, count: number, unsafeDescription?: string): void {
    const index = this.repositories.findIndex((repository) => repository.name === name);
    if (index < 0) throw new Error(`unknown fake repository ${name}`);
    const repository = this.repositories[index];
    this.repositories[index] = Object.freeze({
      ...repository,
      safetyOmitted: count,
      ...(unsafeDescription === undefined ? {} : { description: unsafeDescription }),
    });
  }

  useDuplicateRepositoryList(): void {
    this.duplicateRepository = true;
  }

  usePartialRepositoryList(...omittedNames: string[]): void {
    this.repositoryListRetrieval = 'partial';
    for (const name of omittedNames) this.omittedRepositories.add(name.toLowerCase());
  }

  failAuthentication(rawMessage: string): void {
    this.authErrorMessage = rawMessage;
  }

  async getAuthenticatedUser(signal: AbortSignal): Promise<GithubAuthenticatedUser> {
    this.calls.auth += 1;
    throwIfAborted(signal);
    await Promise.resolve();
    throwIfAborted(signal);
    if (this.authErrorMessage !== undefined) throw new Error(this.authErrorMessage);
    return Object.freeze({ login: 'fatalatra', url: 'https://github.com/fatalatra' });
  }

  async listOwnedRepositories(signal: AbortSignal): Promise<GithubSlice<GithubRepository>> {
    this.calls.repositories += 1;
    throwIfAborted(signal);
    await Promise.resolve();
    throwIfAborted(signal);
    const visible = this.repositories.filter((repository) => (
      !this.omittedRepositories.has(repository.name.toLowerCase())
    ));
    const values = this.duplicateRepository
      ? [...visible, visible[0]]
      : visible;
    return frozenSlice(values, this.repositoryListRetrieval);
  }

  async getRepositorySlice(
    repository: GithubRepository,
    signal: AbortSignal,
  ): Promise<GithubRepositorySlice> {
    this.calls.slices.push(repository.name);
    throwIfAborted(signal);
    const configuration = this.configFor(repository.name);
    if (configuration.hold && !configuration.released) {
      await new Promise<never>((_resolve, reject) => {
        const onAbort = (): void => {
          signal.removeEventListener('abort', onAbort);
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    await Promise.resolve();
    throwIfAborted(signal);
    if (configuration.throwMessage !== undefined) throw new Error(configuration.throwMessage);

    const tree: GithubTreeEntry[] = [{
      path: `src/${repository.name}.ts`,
      type: 'blob',
      sha: shaFor(`${repository.name}:tree`),
      size: 128,
    }];
    const commitSha = configuration.commitSha ?? shaFor(`${repository.name}:commit`);
    const commits: GithubCommit[] = [{
      sha: commitSha,
      title: configuration.unsafeCommitTitle ?? `Refreshed ${repository.name}`,
      timestamp: FIXED_NOW,
      url: `${repository.url}/commit/${commitSha}`,
    }];
    const issues: GithubIssue[] = configuration.issueNumber === undefined ? [] : [{
      number: configuration.issueNumber,
      title: `Issue ${repository.name}`,
      state: 'open',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      url: `${repository.url}/issues/${configuration.issueNumber}`,
    }];
    const pullRequests: GithubPullRequest[] = [];

    return Object.freeze({
      repository,
      tree: this.classSlice(tree, configuration.classes.tree),
      commits: this.classSlice(commits, configuration.classes.commits),
      issues: this.classSlice(issues, configuration.classes.issues),
      pullRequests: this.classSlice(pullRequests, configuration.classes.pullRequests),
    });
  }

  private classSlice<T>(items: readonly T[], configuration: SliceConfiguration): GithubSlice<T> {
    return frozenSlice(
      configuration.retrieval === 'failed' ? [] : items,
      configuration.retrieval,
      configuration.omitted,
    );
  }

  private configFor(name: string): RepositoryConfiguration {
    const configuration = this.configuration.get(name);
    if (!configuration) throw new Error(`unknown fake repository ${name}`);
    return configuration;
  }
}

export interface SnapshotHarness {
  readonly root: string;
  readonly baseDirectory: string;
  readonly bundledPath: string;
  readonly repository: SnapshotRepository;
  readonly paths: SnapshotRepository['paths'];
  readonly transactionSteps: SnapshotRepositoryStep[];
  setFault(step?: SnapshotRepositoryStep): void;
  cleanup(): Promise<void>;
}

export async function createSnapshotHarness(options: {
  readonly current?: SnapshotV2 | null;
  readonly previous?: SnapshotV2 | null;
  readonly bundled?: SnapshotV2;
  readonly afterStep?: (step: SnapshotRepositoryStep) => void | Promise<void>;
} = {}): Promise<SnapshotHarness> {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'gme-task6-snapshot-'));
  const baseDirectory = path.join(root, 'app-data');
  const bundledPath = path.join(root, 'bundled-v2.json');
  const bundled = options.bundled ?? snapshotAt('2026-07-01T00:00:00.000Z');
  await fs.writeFile(bundledPath, assertSafeSnapshot(bundled));

  let fault: SnapshotRepositoryStep | undefined;
  const transactionSteps: SnapshotRepositoryStep[] = [];
  const repository = new SnapshotRepository({
    baseDirectory,
    bundledSnapshotPath: bundledPath,
    now: () => new Date(FIXED_NOW),
    afterStep: async (step) => {
      transactionSteps.push(step);
      await options.afterStep?.(step);
      if (fault === step) {
        fault = undefined;
        throw new Error(`injected ${step}`);
      }
    },
  });

  await fs.mkdir(repository.paths.snapshotsDirectory, { recursive: true });
  const current = options.current === undefined
    ? snapshotAt('2026-07-10T00:00:00.000Z')
    : options.current;
  const previous = options.previous === undefined
    ? snapshotAt('2026-07-09T00:00:00.000Z')
    : options.previous;
  if (current !== null) await fs.writeFile(repository.paths.current, assertSafeSnapshot(current));
  if (previous !== null) await fs.writeFile(repository.paths.previous, assertSafeSnapshot(previous));

  return {
    root,
    baseDirectory,
    bundledPath,
    repository,
    paths: repository.paths,
    transactionSteps,
    setFault(step) {
      fault = step;
    },
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}

export interface RefreshHarness {
  readonly root: string;
  readonly gateway: FakeRefreshGateway;
  readonly repository: SnapshotRepository;
  readonly orchestrator: RefreshOrchestrator;
  readonly paths: SnapshotRepository['paths'];
  readonly diagnostics: RefreshDiagnostic[];
  readonly transactionSteps: SnapshotRepositoryStep[];
  cancelPromotionAt(step?: SnapshotRepositoryStep): void;
  cleanup(): Promise<void>;
}

export async function createRefreshHarness(options: {
  readonly overallTimeoutMs?: number;
  readonly onDiagnostic?: (diagnostic: RefreshDiagnostic) => void;
} = {}): Promise<RefreshHarness> {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'gme-task6-refresh-'));
  const baseDirectory = path.join(root, 'app-data');
  const bundledPath = path.join(root, 'bundled-v2.json');
  const baselineBytes = assertSafeSnapshot(baseline);
  await fs.writeFile(bundledPath, baselineBytes);

  const transactionSteps: SnapshotRepositoryStep[] = [];
  let cancellationStep: SnapshotRepositoryStep | undefined;
  let orchestrator: RefreshOrchestrator | undefined;
  const repository = new SnapshotRepository({
    baseDirectory,
    bundledSnapshotPath: bundledPath,
    now: () => new Date(FIXED_NOW),
    afterStep: (step) => {
      transactionSteps.push(step);
      if (step === cancellationStep) orchestrator?.cancel();
    },
  });
  await fs.mkdir(repository.paths.snapshotsDirectory, { recursive: true });
  await fs.writeFile(repository.paths.current, baselineBytes);

  const gateway = new FakeRefreshGateway();
  const diagnostics: RefreshDiagnostic[] = [];
  orchestrator = new RefreshOrchestrator({
    gateway,
    snapshots: repository,
    now: () => new Date(FIXED_NOW),
    overallTimeoutMs: options.overallTimeoutMs ?? 5_000,
    onDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
      options.onDiagnostic?.(diagnostic);
    },
  });

  return {
    root,
    gateway,
    repository,
    orchestrator,
    paths: repository.paths,
    diagnostics,
    transactionSteps,
    cancelPromotionAt(step) {
      cancellationStep = step;
    },
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}
