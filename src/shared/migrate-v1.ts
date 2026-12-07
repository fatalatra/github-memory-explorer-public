import type {
  Confidence,
  CoverageClass,
  Entity,
  EntityType,
  Relationship,
  SnapshotV2,
} from './contracts';
import { computeLayoutMaps } from './compute-layouts';
import { deriveOpaqueId, normalizeSafeText, normalizeSafeTimestamp } from './safety';
import { validateSnapshotV2 } from './schema';

type JsonRecord = Record<string, unknown>;

const ENTITY_TYPE_MAP = Object.freeze({
  center: 'owner',
  domain: 'domain',
  repo: 'repository',
  artifact: 'artifact',
  commit: 'commit',
  pr: 'pullRequest',
  activity: 'activityBucket',
} satisfies Record<string, EntityType>);

const RELATIONSHIP_TYPE_MAP = Object.freeze({
  contains: 'contains',
  'activity-of': 'activityOf',
  related: 'related',
} satisfies Record<string, Relationship['type']>);

const COVERAGE_CLASSES = [
  'repositories', 'artifacts', 'commits', 'issues', 'pullRequests', 'activityBuckets',
] as const;
type CoverageClassName = typeof COVERAGE_CLASSES[number];
const COVERAGE_CLASS_BY_V1_TYPE: Readonly<Partial<Record<string, CoverageClassName>>> = Object.freeze({
  repo: 'repositories',
  artifact: 'artifacts',
  commit: 'commits',
  pr: 'pullRequests',
  activity: 'activityBuckets',
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown, path: string): JsonRecord {
  if (!isRecord(value)) throw new TypeError(`${path} must be an object`);
  return value;
}

function requiredString(value: JsonRecord, field: string, path: string, allowEmpty = false): string {
  const result = value[field];
  if (typeof result !== 'string' || (!allowEmpty && result.length === 0)) {
    throw new TypeError(`${path}.${field} must be ${allowEmpty ? 'a string' : 'a non-empty string'}`);
  }
  return result;
}

function safeIdentity(value: unknown): string | undefined {
  try {
    return normalizeSafeText(value);
  } catch {
    return undefined;
  }
}

function safeOptional(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    return normalizeSafeText(value);
  } catch {
    return undefined;
  }
}

function confidenceOf(value: unknown, path: string): Confidence {
  if (value !== 'confirmed' && value !== 'inferred') {
    throw new TypeError(`${path}.confidence is unsupported`);
  }
  return value;
}

function finiteSize(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function safeTimestamp(value: unknown, path: string): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  let timestamp: string;
  try {
    timestamp = normalizeSafeTimestamp(value);
  } catch {
    return undefined;
  }
  if (timestamp !== undefined && !Number.isFinite(Date.parse(timestamp))) {
    throw new TypeError(`${path}.date must be an ISO-compatible timestamp`);
  }
  return timestamp;
}

function safeUrl(value: unknown): string | undefined {
  const url = safeOptional(value);
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'github.com' ? url : undefined;
  } catch {
    return undefined;
  }
}

function sourceReference(identity: string): string {
  return deriveOpaqueId('source', identity);
}

function extractSha(node: JsonRecord): string | undefined {
  const url = typeof node.url === 'string' ? node.url : '';
  const fromUrl = /\/commit\/([a-f0-9]{7,64})(?:$|[/?#])/i.exec(url)?.[1];
  const id = typeof node.id === 'string' ? node.id : '';
  const fromId = /:([a-f0-9]{7,64})$/i.exec(id)?.[1];
  return (fromUrl ?? fromId)?.toLowerCase();
}

function extractNumber(node: JsonRecord): number | undefined {
  const url = typeof node.url === 'string' ? node.url : '';
  const text = /\/pull\/(\d+)(?:$|[/?#])/.exec(url)?.[1]
    ?? (typeof node.id === 'string' ? /:(\d+)$/.exec(node.id)?.[1] : undefined);
  if (text === undefined) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function countFromBucketLabel(entity: Entity): number {
  const matched = /(?:^|\s|·)(\d+)(?:\s|$)/u.exec(entity.label)?.[1];
  return matched === undefined ? 0 : Number(matched);
}

function integerFrom(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

function arrayOfRecords(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function coverageGroupByRepository(input: JsonRecord): Map<string, JsonRecord> {
  const result = new Map<string, JsonRecord>();
  const coverage = isRecord(input.coverage) ? input.coverage : {};
  for (const group of arrayOfRecords(coverage.groups)) {
    if (!Array.isArray(group.repositories)) continue;
    for (const repository of group.repositories) {
      if (typeof repository === 'string') result.set(repository, group);
    }
  }
  return result;
}

function partialFlagFor(group: JsonRecord | undefined, className: CoverageClassName): boolean {
  if (!group || !isRecord(group.partialFlags)) return true;
  const field: Record<CoverageClassName, string> = {
    repositories: 'repositories',
    artifacts: 'artifacts',
    commits: 'commits',
    issues: 'issues',
    pullRequests: 'prs',
    activityBuckets: 'commits',
  };
  return group.partialFlags[field[className]] !== false;
}

function loadedFor(
  className: CoverageClassName,
  repositoryId: string,
  entities: readonly Entity[],
): number {
  const repositoryEntities = entities.filter((entity) => entity.repositoryId === repositoryId);
  if (className === 'repositories') return 1;
  if (className === 'artifacts') return repositoryEntities.filter((entity) => entity.type === 'artifact').length;
  if (className === 'activityBuckets') {
    return repositoryEntities.filter((entity) => entity.type === 'activityBucket').length;
  }
  const bucketState: Record<'commits' | 'issues' | 'pullRequests', string> = {
    commits: 'commit',
    issues: 'issue',
    pullRequests: 'pr',
  };
  const state = bucketState[className as keyof typeof bucketState];
  const bucketTotal = repositoryEntities
    .filter((entity) => entity.type === 'activityBucket' && entity.state === state)
    .reduce((sum, entity) => sum + countFromBucketLabel(entity), 0);
  if (bucketTotal > 0) return bucketTotal;
  const eventType: Record<'commits' | 'issues' | 'pullRequests', EntityType> = {
    commits: 'commit',
    issues: 'issue',
    pullRequests: 'pullRequest',
  };
  return repositoryEntities.filter((entity) => entity.type === eventType[className as keyof typeof eventType]).length;
}

function makeCoverage(
  input: JsonRecord,
  entities: readonly Entity[],
  repositoryIdByName: ReadonlyMap<string, string>,
  migrationOmissions: ReadonlyMap<string, number>,
): Record<string, CoverageClass> {
  const coverage: Record<string, CoverageClass> = {};
  const groupByRepository = coverageGroupByRepository(input);
  const repositoryNames = new Set<string>();
  for (const node of arrayOfRecords(input.nodes)) {
    if (node.type !== 'repo') continue;
    const name = safeIdentity(node.repo);
    if (name !== undefined) repositoryNames.add(name);
  }
  const repositoryEntries = [...repositoryNames]
    .sort(compareText)
    .map((name) => ({ name, id: repositoryIdByName.get(name) }));

  for (const { id, name } of repositoryEntries) {
    const group = groupByRepository.get(name);
    for (const className of COVERAGE_CLASSES) {
      coverage[`${name}:${className}`] = {
        retrieval: partialFlagFor(group, className) ? 'partial' : 'complete',
        safety: 'clean',
        loaded: id === undefined ? 0 : loadedFor(className, id, entities),
        omitted: 0,
        note: 'Migrated from the bounded read-only V1 baseline.',
      };
    }
  }

  const rawCoverage = isRecord(input.coverage) ? input.coverage : {};
  let allocated = 0;
  for (const group of arrayOfRecords(rawCoverage.groups)) {
    const repositories = Array.isArray(group.repositories)
      ? group.repositories.filter((value): value is string => typeof value === 'string').sort(compareText)
      : [];
    const counts = isRecord(group.counts) ? group.counts : {};
    const omissions: Array<[CoverageClassName, number]> = [
      ['commits', integerFrom(counts.commitsOmittedForSafety)],
      ['issues', integerFrom(counts.issuesOmittedForSafety)],
      ['pullRequests', integerFrom(counts.prsOmittedForSafety)],
    ];
    for (const [className, omitted] of omissions) {
      if (omitted === 0) continue;
      const target = repositories
        .map((repository) => ({ repository, item: coverage[`${repository}:${className}`] }))
        .filter((entry): entry is { repository: string; item: CoverageClass } => entry.item !== undefined)
        .sort((left, right) => right.item.loaded - left.item.loaded || compareText(left.repository, right.repository))[0];
      if (!target) throw new Error(`cannot allocate V1 ${className} safety coverage`);
      target.item.omitted += omitted;
      target.item.safety = 'filtered';
      target.item.note = 'Migrated V1 coverage includes filtered records; omitted text was not retained.';
      allocated += omitted;
    }
  }

  const omittedForSafety = isRecord(rawCoverage.omittedForSafety) ? rawCoverage.omittedForSafety : {};
  const declaredTotal = integerFrom(omittedForSafety.total);
  if (allocated > declaredTotal) throw new Error('V1 safety coverage totals are inconsistent');
  if (declaredTotal > allocated) {
    const target = repositoryEntries
      .map(({ name }) => ({ name, item: coverage[`${name}:commits`] }))
      .sort((left, right) => right.item.loaded - left.item.loaded || compareText(left.name, right.name))[0];
    if (!target) throw new Error('cannot preserve V1 safety omissions');
    target.item.omitted += declaredTotal - allocated;
    target.item.safety = 'filtered';
    target.item.note = 'Migrated V1 coverage includes filtered records; omitted text was not retained.';
  }
  for (const [key, omitted] of migrationOmissions) {
    const item = coverage[key];
    if (!item || omitted === 0) continue;
    item.omitted += omitted;
    item.safety = 'filtered';
    item.note = 'Migration removed unsafe entity identity data; omitted text was not retained.';
  }
  return coverage;
}

export function migrateV1(value: unknown): SnapshotV2 {
  const input = asRecord(value, 'V1 dataset');
  if (input.owner !== 'fatalatra') throw new TypeError('V1 dataset owner must be fatalatra');
  if (!Array.isArray(input.nodes)) throw new TypeError('V1 dataset nodes must be an array');
  if (!Array.isArray(input.edges)) throw new TypeError('V1 dataset edges must be an array');
  const nodes = input.nodes.map((node, index) => asRecord(node, `V1 node[${index}]`));
  const edges = input.edges.map((edge, index) => asRecord(edge, `V1 edge[${index}]`));

  const rawIds = new Set<string>();
  for (const [index, node] of nodes.entries()) {
    const id = requiredString(node, 'id', `V1 node[${index}]`);
    if (rawIds.has(id)) throw new Error(`duplicate V1 entity id ${id}`);
    rawIds.add(id);
    const type = requiredString(node, 'type', `V1 node[${index}]`);
    if (!Object.hasOwn(ENTITY_TYPE_MAP, type)) throw new Error(`unknown V1 entity type ${type}`);
  }
  for (const [index, edge] of edges.entries()) {
    const source = requiredString(edge, 'source', `V1 edge[${index}]`);
    const target = requiredString(edge, 'target', `V1 edge[${index}]`);
    if (!rawIds.has(source) || !rawIds.has(target)) {
      throw new Error(`missing relationship endpoint in V1 edge[${index}]`);
    }
    const type = requiredString(edge, 'type', `V1 edge[${index}]`);
    if (!Object.hasOwn(RELATIONSHIP_TYPE_MAP, type)) throw new Error(`unknown V1 relationship type ${type}`);
  }

  const repositoryRawIdByName = new Map<string, string>();
  const domainRawIdByName = new Map<string, string>();
  for (const [index, node] of nodes.entries()) {
    const type = requiredString(node, 'type', `V1 node[${index}]`);
    if (type === 'repo') {
      const name = requiredString(node, 'repo', `V1 node[${index}]`);
      repositoryRawIdByName.set(name, requiredString(node, 'id', `V1 node[${index}]`));
    }
    if (type === 'domain') {
      const name = requiredString(node, 'domain', `V1 node[${index}]`);
      domainRawIdByName.set(name, requiredString(node, 'id', `V1 node[${index}]`));
    }
  }

  const retainedRawIds = new Set<string>();
  for (const [index, node] of nodes.entries()) {
    const path = `V1 node[${index}]`;
    const rawId = requiredString(node, 'id', path);
    const repoName = requiredString(node, 'repo', path, true);
    const domainName = requiredString(node, 'domain', path, true);
    if (repoName && !repositoryRawIdByName.has(repoName)) throw new Error(`${path} references an unknown repository`);
    if (domainName && !domainRawIdByName.has(domainName)) throw new Error(`${path} references an unknown domain`);
    if (safeIdentity(rawId) !== undefined
      && safeIdentity(node.label) !== undefined
      && (!repoName || safeIdentity(repoName) !== undefined)
      && (!domainName || safeIdentity(domainName) !== undefined)) {
      retainedRawIds.add(rawId);
    }
  }

  let removedParent = true;
  while (removedParent) {
    removedParent = false;
    for (const [index, node] of nodes.entries()) {
      const path = `V1 node[${index}]`;
      const rawId = requiredString(node, 'id', path);
      if (!retainedRawIds.has(rawId)) continue;
      const rawType = requiredString(node, 'type', path);
      const repoName = requiredString(node, 'repo', path, true);
      const domainName = requiredString(node, 'domain', path, true);
      const repositoryRawId = repoName ? repositoryRawIdByName.get(repoName) : undefined;
      const domainRawId = domainName ? domainRawIdByName.get(domainName) : undefined;
      const missingParent = rawType === 'repo'
        ? domainRawId === undefined || !retainedRawIds.has(domainRawId)
        : !['center', 'domain'].includes(rawType)
          && (repositoryRawId === undefined
            || domainRawId === undefined
            || !retainedRawIds.has(repositoryRawId)
            || !retainedRawIds.has(domainRawId));
      if (missingParent) {
        retainedRawIds.delete(rawId);
        removedParent = true;
      }
    }
  }

  const migrationOmissions = new Map<string, number>();
  for (const [index, node] of nodes.entries()) {
    const path = `V1 node[${index}]`;
    const rawId = requiredString(node, 'id', path);
    if (retainedRawIds.has(rawId)) continue;
    const rawType = requiredString(node, 'type', path);
    const className = COVERAGE_CLASS_BY_V1_TYPE[rawType];
    const repoName = safeIdentity(requiredString(node, 'repo', path, true));
    if (!className || !repoName) continue;
    const key = `${repoName}:${className}`;
    migrationOmissions.set(key, (migrationOmissions.get(key) ?? 0) + 1);
  }

  const idByRawId = new Map<string, string>();
  const entities: Entity[] = [];
  const repositoryIdByName = new Map<string, string>();
  for (const [index, node] of nodes.entries()) {
    const path = `V1 node[${index}]`;
    const rawId = requiredString(node, 'id', path);
    if (!retainedRawIds.has(rawId)) continue;
    const rawType = requiredString(node, 'type', path);
    const type = ENTITY_TYPE_MAP[rawType as keyof typeof ENTITY_TYPE_MAP];
    const identity = safeIdentity(rawId);
    const label = safeIdentity(node.label);
    if (identity === undefined || label === undefined) throw new Error(`${path} lost a retained safe identity`);

    const repoName = requiredString(node, 'repo', path, true);
    const domainName = requiredString(node, 'domain', path, true);
    const safeRepoName = repoName ? safeIdentity(repoName) : undefined;
    const safeDomainName = domainName ? safeIdentity(domainName) : undefined;
    if ((repoName && safeRepoName === undefined) || (domainName && safeDomainName === undefined)) {
      throw new Error(`${path} lost a retained safe parent identity`);
    }
    const repositoryRawId = repoName ? repositoryRawIdByName.get(repoName) : undefined;
    const domainRawId = domainName ? domainRawIdByName.get(domainName) : undefined;
    const safeRepositoryRawId = repositoryRawId ? safeIdentity(repositoryRawId) : undefined;
    const safeDomainRawId = domainRawId ? safeIdentity(domainRawId) : undefined;
    if ((repositoryRawId && safeRepositoryRawId === undefined) || (domainRawId && safeDomainRawId === undefined)) {
      throw new Error(`${path} lost a retained safe parent id`);
    }
    const repositoryId = safeRepositoryRawId ? deriveOpaqueId('repository', safeRepositoryRawId) : undefined;
    const domainId = safeDomainRawId ? deriveOpaqueId('domain', safeDomainRawId) : undefined;

    const id = deriveOpaqueId(type, identity);
    const entity: Entity = {
      id,
      type,
      label,
      confidence: confidenceOf(node.confidence, path),
      sourceRef: sourceReference(identity),
    };
    if (type !== 'repository' && repositoryId) entity.repositoryId = repositoryId;
    if (!['owner', 'domain'].includes(type) && domainId) entity.domainId = domainId;
    const summary = safeOptional(node.summary);
    if (summary !== undefined) entity.summary = summary;
    if (type === 'artifact') entity.path = label;
    if (type === 'commit') entity.sha = extractSha(node);
    if (type === 'pullRequest') entity.number = extractNumber(node);
    const state = safeOptional(node.state);
    if (state !== undefined) entity.state = state;
    const timestamp = safeTimestamp(node.date, path);
    if (timestamp !== undefined) entity.timestamp = timestamp;
    const url = safeUrl(node.url);
    if (url !== undefined) entity.url = url;
    const sizeMetric = finiteSize(node.size);
    if (sizeMetric !== undefined) entity.sizeMetric = sizeMetric;
    if (type === 'activityBucket') entity.evidenceRefs = [];

    if (idByRawId.has(rawId) || entities.some((candidate) => candidate.id === id)) {
      throw new Error(`V1 entity identity collision for ${rawId}`);
    }
    idByRawId.set(rawId, id);
    entities.push(entity);
    if (type === 'repository') repositoryIdByName.set(safeRepoName || label, id);
  }

  const retainedIds = new Set(entities.map((entity) => entity.id));
  for (const bucket of entities.filter((entity) => entity.type === 'activityBucket')) {
    const month = bucket.timestamp?.slice(0, 7);
    const eventType = bucket.state === 'commit'
      ? 'commit'
      : bucket.state === 'issue'
        ? 'issue'
        : bucket.state === 'pr'
          ? 'pullRequest'
          : undefined;
    bucket.evidenceRefs = entities
      .filter((entity) => (
        entity.repositoryId === bucket.repositoryId
        && entity.timestamp?.slice(0, 7) === month
        && ['commit', 'issue', 'pullRequest'].includes(entity.type)
        && (eventType === undefined || entity.type === eventType)
      ))
      .map((entity) => entity.id)
      .sort(compareText);
  }

  const relationships: Relationship[] = [];
  for (const [index, edge] of edges.entries()) {
    const rawSource = requiredString(edge, 'source', `V1 edge[${index}]`);
    const rawTarget = requiredString(edge, 'target', `V1 edge[${index}]`);
    const source = idByRawId.get(rawSource);
    const target = idByRawId.get(rawTarget);
    if (!source || !target || !retainedIds.has(source) || !retainedIds.has(target)) continue;
    const rawType = requiredString(edge, 'type', `V1 edge[${index}]`);
    const type = RELATIONSHIP_TYPE_MAP[rawType as keyof typeof RELATIONSHIP_TYPE_MAP];
    const identity = JSON.stringify([index, rawSource, rawTarget, rawType]);
    relationships.push({
      id: deriveOpaqueId('relationship', identity),
      source,
      target,
      type,
      confidence: confidenceOf(edge.confidence, `V1 edge[${index}]`),
      sourceRef: sourceReference(identity),
    });
  }

  const generatedAt = normalizeSafeTimestamp(requiredString(input, 'generatedAt', 'V1 dataset'));
  if (!Number.isFinite(Date.parse(generatedAt))) throw new TypeError('V1 dataset generatedAt is invalid');
  const snapshot: SnapshotV2 = {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt,
    sanitizerVersion: '2.0.0',
    entities,
    relationships,
    layouts: computeLayoutMaps(entities, relationships),
    coverage: makeCoverage(input, entities, repositoryIdByName, migrationOmissions),
  };
  validateSnapshotV2(snapshot);
  return snapshot;
}
