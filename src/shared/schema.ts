import type {
  Confidence,
  CoverageClass,
  Entity,
  EntityType,
  LayoutName,
  Relationship,
  SnapshotV2,
} from './contracts';

const ENTITY_TYPES = new Set<EntityType>([
  'owner', 'domain', 'repository', 'module', 'artifact', 'file',
  'commit', 'issue', 'pullRequest', 'activityBucket',
]);
const RELATIONSHIP_TYPES = new Set<Relationship['type']>([
  'contains', 'activityOf', 'related', 'references',
]);
const CONFIDENCES = new Set<Confidence>(['confirmed', 'inferred']);
const LAYOUT_NAMES: readonly LayoutName[] = ['galaxy', 'blueprint', 'chronicle'];
const RETRIEVAL_STATUSES = new Set<CoverageClass['retrieval']>(['complete', 'partial', 'stale']);
const SAFETY_STATUSES = new Set<CoverageClass['safety']>(['clean', 'filtered']);
const ISO_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/u;
const SOURCE_REFERENCE = /^source:[a-f0-9]{20}$/u;

const TOP_LEVEL_FIELDS = [
  'schemaVersion', 'refreshScopeVersion', 'owner', 'generatedAt',
  'sanitizerVersion', 'entities', 'relationships', 'layouts', 'coverage',
] as const;
const ENTITY_FIELDS = [
  'id', 'type', 'label', 'confidence', 'sourceRef', 'repositoryId', 'domainId',
  'summary', 'path', 'sha', 'number', 'state', 'timestamp', 'url', 'sizeMetric',
  'evidenceRefs',
] as const;
const RELATIONSHIP_FIELDS = ['id', 'source', 'target', 'type', 'confidence', 'sourceRef', 'relation'] as const;
const COVERAGE_FIELDS = ['retrieval', 'safety', 'loaded', 'omitted', 'note'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${path} must be an object`);
  return value;
}

function assertKnownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  const allowedFields = new Set(allowed);
  for (const field of Object.keys(value)) {
    if (!allowedFields.has(field)) throw new TypeError(`${path} has unknown field ${field}`);
  }
}

function requiredString(value: Record<string, unknown>, field: string, path: string): string {
  const result = value[field];
  if (typeof result !== 'string' || result.length === 0) {
    throw new TypeError(`${path}.${field} must be a non-empty string`);
  }
  return result;
}

function optionalString(value: Record<string, unknown>, field: string, path: string): string | undefined {
  const result = value[field];
  if (result === undefined) return undefined;
  if (typeof result !== 'string' || result.length === 0) {
    throw new TypeError(`${path}.${field} must be a non-empty string when present`);
  }
  return result;
}

function assertIsoTimestamp(value: string, path: string): void {
  const match = ISO_UTC_TIMESTAMP.exec(value);
  if (!match) throw new TypeError(`${path} must be a strict ISO UTC timestamp`);
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const [year, month, day, hour, minute, second] = [
    yearText, monthText, dayText, hourText, minuteText, secondText,
  ].map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, 0);
  if (calendar.getUTCFullYear() !== year
    || calendar.getUTCMonth() !== month - 1
    || calendar.getUTCDate() !== day
    || calendar.getUTCHours() !== hour
    || calendar.getUTCMinutes() !== minute
    || calendar.getUTCSeconds() !== second) {
    throw new TypeError(`${path} must be a valid ISO UTC calendar timestamp`);
  }
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TypeError(`${path} must be a non-negative safe integer`);
  }
  return value as number;
}

function validateEntity(value: unknown, index: number): Entity {
  const path = `snapshot.entities[${index}]`;
  const entity = asRecord(value, path);
  assertKnownFields(entity, ENTITY_FIELDS, path);
  const id = requiredString(entity, 'id', path);
  const type = requiredString(entity, 'type', path);
  if (!ENTITY_TYPES.has(type as EntityType)) throw new TypeError(`${path}.type is unsupported`);
  if (id !== `${type}:${id.slice(type.length + 1)}` || !new RegExp(`^${type}:[a-f0-9]{20}$`).test(id)) {
    throw new TypeError(`${path}.id must be an opaque ${type} id`);
  }
  requiredString(entity, 'label', path);
  const confidence = requiredString(entity, 'confidence', path);
  if (!CONFIDENCES.has(confidence as Confidence)) throw new TypeError(`${path}.confidence is unsupported`);
  const sourceRef = requiredString(entity, 'sourceRef', path);
  if (!SOURCE_REFERENCE.test(sourceRef)) throw new TypeError(`${path}.sourceRef must be an opaque source reference`);

  for (const field of ['repositoryId', 'domainId', 'summary', 'path', 'sha', 'state', 'timestamp', 'url']) {
    optionalString(entity, field, path);
  }
  if (entity.timestamp !== undefined) assertIsoTimestamp(entity.timestamp as string, `${path}.timestamp`);
  if (entity.sha !== undefined && !/^[a-f0-9]{7,64}$/i.test(entity.sha as string)) {
    throw new TypeError(`${path}.sha must be a hexadecimal Git object id`);
  }
  if (entity.url !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(entity.url as string);
    } catch {
      throw new TypeError(`${path}.url must be a valid URL`);
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      throw new TypeError(`${path}.url must use https://github.com`);
    }
  }
  if (entity.number !== undefined && (!Number.isSafeInteger(entity.number) || (entity.number as number) <= 0)) {
    throw new TypeError(`${path}.number must be a positive safe integer`);
  }
  if (entity.sizeMetric !== undefined && (
    typeof entity.sizeMetric !== 'number'
    || !Number.isFinite(entity.sizeMetric)
    || entity.sizeMetric < 0
  )) {
    throw new TypeError(`${path}.sizeMetric must be a finite non-negative number`);
  }
  if (entity.evidenceRefs !== undefined) {
    if (!Array.isArray(entity.evidenceRefs)) throw new TypeError(`${path}.evidenceRefs must be an array`);
    const references = entity.evidenceRefs.map((reference, referenceIndex) => {
      if (typeof reference !== 'string' || reference.length === 0) {
        throw new TypeError(`${path}.evidenceRefs[${referenceIndex}] must be a non-empty string`);
      }
      return reference;
    });
    if (new Set(references).size !== references.length) throw new TypeError(`${path}.evidenceRefs must be unique`);
  }
  return entity as unknown as Entity;
}

function validateRelationship(value: unknown, index: number): Relationship {
  const path = `snapshot.relationships[${index}]`;
  const relationship = asRecord(value, path);
  assertKnownFields(relationship, RELATIONSHIP_FIELDS, path);
  const id = requiredString(relationship, 'id', path);
  if (!/^relationship:[a-f0-9]{20}$/.test(id)) {
    throw new TypeError(`${path}.id must be an opaque relationship id`);
  }
  requiredString(relationship, 'source', path);
  requiredString(relationship, 'target', path);
  const type = requiredString(relationship, 'type', path);
  if (!RELATIONSHIP_TYPES.has(type as Relationship['type'])) {
    throw new TypeError(`${path}.type is unsupported`);
  }
  const confidence = requiredString(relationship, 'confidence', path);
  if (!CONFIDENCES.has(confidence as Confidence)) throw new TypeError(`${path}.confidence is unsupported`);
  const sourceRef = requiredString(relationship, 'sourceRef', path);
  if (!SOURCE_REFERENCE.test(sourceRef)) {
    throw new TypeError(`${path}.sourceRef must be an opaque source reference`);
  }
  if (relationship.relation !== undefined) {
    if (typeof relationship.relation !== 'string'
      || relationship.relation.length === 0
      || relationship.relation.length > 64
      || !/^[a-z_]+$/.test(relationship.relation)) {
      throw new TypeError(`${path}.relation must be a lowercase snake_case string of at most 64 characters`);
    }
  }
  return relationship as unknown as Relationship;
}

function isLegalRelationshipTuple(source: Entity, target: Entity, type: Relationship['type']): boolean {
  if (type === 'contains') {
    if (source.type === 'owner') return target.type === 'domain';
    if (source.type === 'domain') return target.type === 'repository' && target.domainId === source.id;
    if (source.type === 'repository') {
      return ['module', 'artifact', 'file'].includes(target.type) && target.repositoryId === source.id;
    }
    if (source.type === 'module') {
      return ['artifact', 'file'].includes(target.type)
        && source.repositoryId !== undefined
        && target.repositoryId === source.repositoryId;
    }
    return false;
  }
  if (type === 'activityOf') {
    return ['commit', 'issue', 'pullRequest', 'activityBucket'].includes(source.type)
      && target.type === 'repository'
      && source.repositoryId === target.id;
  }
  if (type === 'related') {
    return source.type === 'repository' && target.type === 'repository' && source.id !== target.id;
  }
  return !['owner', 'domain'].includes(source.type) && target.type !== 'owner' && source.id !== target.id;
}

function validateCoverage(value: unknown, key: string): CoverageClass {
  const path = `snapshot.coverage[${JSON.stringify(key)}]`;
  const coverage = asRecord(value, path);
  assertKnownFields(coverage, COVERAGE_FIELDS, path);
  const retrieval = requiredString(coverage, 'retrieval', path);
  if (!RETRIEVAL_STATUSES.has(retrieval as CoverageClass['retrieval'])) {
    throw new TypeError(`${path}.retrieval is unsupported`);
  }
  const safety = requiredString(coverage, 'safety', path);
  if (!SAFETY_STATUSES.has(safety as CoverageClass['safety'])) {
    throw new TypeError(`${path}.safety is unsupported`);
  }
  nonNegativeInteger(coverage.loaded, `${path}.loaded`);
  nonNegativeInteger(coverage.omitted, `${path}.omitted`);
  optionalString(coverage, 'note', path);
  return coverage as unknown as CoverageClass;
}

export function validateSnapshotV2(value: unknown): SnapshotV2 {
  const snapshot = asRecord(value, 'snapshot');
  assertKnownFields(snapshot, TOP_LEVEL_FIELDS, 'snapshot');
  if (snapshot.schemaVersion !== 2) throw new TypeError('snapshot.schemaVersion must be 2');
  if (snapshot.refreshScopeVersion !== 1) throw new TypeError('snapshot.refreshScopeVersion must be 1');
  if (snapshot.owner !== 'fatalatra') throw new TypeError('snapshot.owner must be fatalatra');
  const generatedAt = requiredString(snapshot, 'generatedAt', 'snapshot');
  assertIsoTimestamp(generatedAt, 'snapshot.generatedAt');
  requiredString(snapshot, 'sanitizerVersion', 'snapshot');
  if (!Array.isArray(snapshot.entities)) throw new TypeError('snapshot.entities must be an array');
  if (!Array.isArray(snapshot.relationships)) throw new TypeError('snapshot.relationships must be an array');

  const entities = snapshot.entities.map(validateEntity);
  const entityById = new Map<string, Entity>();
  for (const entity of entities) {
    if (entityById.has(entity.id)) throw new TypeError(`duplicate entity id ${entity.id}`);
    entityById.set(entity.id, entity);
  }
  if (entities.filter((entity) => entity.type === 'owner').length !== 1) {
    throw new TypeError('snapshot must contain exactly one owner entity');
  }

  for (const [index, entity] of entities.entries()) {
    if (entity.repositoryId !== undefined && entityById.get(entity.repositoryId)?.type !== 'repository') {
      throw new TypeError(`snapshot.entities[${index}].repositoryId must reference a repository`);
    }
    if (entity.domainId !== undefined && entityById.get(entity.domainId)?.type !== 'domain') {
      throw new TypeError(`snapshot.entities[${index}].domainId must reference a domain`);
    }
    if (entity.type === 'owner' || entity.type === 'domain') {
      if (entity.repositoryId !== undefined || entity.domainId !== undefined) {
        throw new TypeError(`snapshot.entities[${index}] anchor must not declare parent ids`);
      }
    } else if (entity.type === 'repository') {
      if (entity.repositoryId !== undefined || entity.domainId === undefined) {
        throw new TypeError(`snapshot.entities[${index}] repository must declare exactly one domain parent`);
      }
    } else {
      if (entity.repositoryId === undefined || entity.domainId === undefined) {
        throw new TypeError(`snapshot.entities[${index}] must declare repositoryId and domainId parents`);
      }
      const repository = entityById.get(entity.repositoryId);
      if (repository?.domainId !== entity.domainId) {
        throw new TypeError(`snapshot.entities[${index}] parent repository and domain must agree`);
      }
    }
    if (entity.evidenceRefs !== undefined && entity.type !== 'activityBucket') {
      throw new TypeError(`snapshot.entities[${index}].evidenceRefs is only valid for an activityBucket`);
    }
    for (const reference of entity.evidenceRefs ?? []) {
      const evidence = entityById.get(reference);
      if (!evidence || !['commit', 'issue', 'pullRequest'].includes(evidence.type)) {
        throw new TypeError(`snapshot.entities[${index}].evidenceRefs must reference retained events`);
      }
      if (evidence.repositoryId !== entity.repositoryId
        || evidence.timestamp === undefined
        || entity.timestamp === undefined
        || evidence.timestamp.slice(0, 7) !== entity.timestamp.slice(0, 7)) {
        throw new TypeError(`snapshot.entities[${index}].evidenceRefs must share repository and month`);
      }
    }
  }

  const relationships = snapshot.relationships.map(validateRelationship);
  const relationshipIds = new Set<string>();
  for (const relationship of relationships) {
    if (relationshipIds.has(relationship.id)) throw new TypeError(`duplicate relationship id ${relationship.id}`);
    relationshipIds.add(relationship.id);
    const source = entityById.get(relationship.source);
    const target = entityById.get(relationship.target);
    if (!source || !target) {
      throw new TypeError(`relationship ${relationship.id} has a missing endpoint`);
    }
    if (!isLegalRelationshipTuple(source, target, relationship.type)) {
      throw new TypeError(`relationship ${relationship.id} has an illegal type tuple`);
    }
  }

  const layouts = asRecord(snapshot.layouts, 'snapshot.layouts');
  assertKnownFields(layouts, LAYOUT_NAMES, 'snapshot.layouts');
  const expectedIds = [...entityById.keys()].sort();
  for (const layoutName of LAYOUT_NAMES) {
    const layout = asRecord(layouts[layoutName], `snapshot.layouts.${layoutName}`);
    const actualIds = Object.keys(layout).sort();
    if (actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index])) {
      throw new TypeError(`snapshot layout ${layoutName} must contain exactly every entity id`);
    }
    for (const id of expectedIds) {
      const point = asRecord(layout[id], `snapshot.layouts.${layoutName}[${JSON.stringify(id)}]`);
      assertKnownFields(point, ['x', 'y'], `snapshot.layouts.${layoutName}[${JSON.stringify(id)}]`);
      if (typeof point.x !== 'number' || !Number.isFinite(point.x)
        || typeof point.y !== 'number' || !Number.isFinite(point.y)) {
        throw new TypeError(`snapshot layout ${layoutName} has a non-finite point for ${id}`);
      }
    }
  }

  const coverage = asRecord(snapshot.coverage, 'snapshot.coverage');
  for (const [key, item] of Object.entries(coverage)) {
    if (key.length === 0) throw new TypeError('snapshot.coverage keys must be non-empty');
    validateCoverage(item, key);
  }

  return value as SnapshotV2;
}
