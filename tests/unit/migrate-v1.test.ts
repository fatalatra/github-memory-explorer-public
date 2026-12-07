import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Entity, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { computeLayoutMaps } from '../../src/shared/compute-layouts';
import { migrateV1 } from '../../src/shared/migrate-v1';
import { REFRESH_SCOPE_V1 } from '../../src/shared/refresh-scope';
import { validateSnapshotV2 } from '../../src/shared/schema';
import { describe, expect, it } from 'vitest';

/**
 * The V1 corpus lives OUTSIDE the repo (never vendored — it was imported from a sibling
 * checkout since the initial commit 09c22f1). Tests that need it are skipped unless the
 * dataset is found; to enable them, place github-memory-dataset.json at
 * <repo>/../../work/github-memory/ or point GME_V1_DATASET at the file, e.g.
 * GME_V1_DATASET=/path/to/github-memory-dataset.json npx vitest run
 */
const datasetPath = process.env.GME_V1_DATASET
  ?? resolve(process.cwd(), '..', '..', 'work', 'github-memory', 'github-memory-dataset.json');
const datasetAvailable = existsSync(datasetPath);

interface V1DatasetNode {
  type: string;
  id: string;
  label: string;
  repo?: string;
  summary?: string;
}
interface V1Dataset {
  owner: string;
  nodes: V1DatasetNode[];
  edges: Array<{ source: string; target: string }>;
}

// Typed non-nullable so the gated tests below compile unchanged; the undefined case is
// never dereferenced because every consumer sits behind a datasetAvailable skipIf gate.
const baseline = (datasetAvailable
  ? JSON.parse(readFileSync(datasetPath, 'utf8'))
  : undefined) as V1Dataset;

describe.skipIf(!datasetAvailable)('V1 to V2 migration [needs GME_V1_DATASET]', () => {
  it('migrates the bundled V1 totals, names, and exact safety omissions', () => {
    const value = migrateV1(baseline);

    expect(value.schemaVersion).toBe(2);
    expect(value.refreshScopeVersion).toBe(1);
    expect(value.owner).toBe('fatalatra');
    expect(value.entities.filter((entity) => entity.type === 'repository')).toHaveLength(9);
    expect(value.entities).toHaveLength(79);
    expect(value.relationships).toHaveLength(83);
    expect(value.entities.some((entity) => entity.type === 'owner')).toBe(true);
    expect(value.entities.some((entity) => entity.type === 'pullRequest')).toBe(true);
    expect(Object.values(value.coverage).reduce((sum, item) => sum + item.omitted, 0)).toBe(19);
    expect(Object.values(value.coverage).every((item) => (
      Object.keys(item).every((field) => ['retrieval', 'safety', 'loaded', 'omitted', 'note'].includes(field))
    ))).toBe(true);
  });

  it('uses opaque deterministic IDs and preserves every relationship endpoint', () => {
    const first = migrateV1(baseline);
    const second = migrateV1(baseline);
    const ids = new Set(first.entities.map((entity) => entity.id));

    expect(second).toEqual(first);
    for (const entity of first.entities) {
      expect(entity.id).toMatch(new RegExp(`^${entity.type}:[a-f0-9]{20}$`));
    }
    const rawOwnerId = baseline.nodes.find((node) => node.type === 'center')!.id;
    const expectedOwnerDigest = createHash('sha256').update(rawOwnerId, 'utf8').digest('hex').slice(0, 20);
    expect(first.entities.find((entity) => entity.type === 'owner')?.id).toBe(`owner:${expectedOwnerDigest}`);
    for (const relationship of first.relationships) {
      expect(relationship.id).toMatch(/^relationship:[a-f0-9]{20}$/);
      expect(ids.has(relationship.source)).toBe(true);
      expect(ids.has(relationship.target)).toBe(true);
    }
  });

  it('links activity-bucket evidence only to safe events in the same repository and month', () => {
    const value = migrateV1(baseline);
    const byId = new Map(value.entities.map((entity) => [entity.id, entity]));

    for (const bucket of value.entities.filter((entity) => entity.type === 'activityBucket')) {
      expect(Array.isArray(bucket.evidenceRefs)).toBe(true);
      for (const reference of bucket.evidenceRefs ?? []) {
        const evidence = byId.get(reference);
        expect(evidence).toBeDefined();
        expect(['commit', 'issue', 'pullRequest']).toContain(evidence?.type);
        expect(evidence?.repositoryId).toBe(bucket.repositoryId);
        expect(evidence?.timestamp?.slice(0, 7)).toBe(bucket.timestamp?.slice(0, 7));
      }
    }
  });

  it('drops an unsafe optional summary but drops the whole entity for an unsafe identity label', () => {
    const optionalInput = structuredClone(baseline);
    const optionalNode = optionalInput.nodes.find((node) => node.type === 'artifact')!;
    optionalNode.summary = 'password=not-retained';
    const optionalOutput = migrateV1(optionalInput);
    const optionalEntity = optionalOutput.entities.find((entity) => entity.label === optionalNode.label);
    expect(optionalEntity).toBeDefined();
    expect(optionalEntity).not.toHaveProperty('summary');

    const identityInput = structuredClone(baseline);
    const identityNode = identityInput.nodes.find((node) => node.type === 'artifact')!;
    identityNode.label = 'owner@example.com';
    const identityOutput = migrateV1(identityInput);
    expect(identityOutput.entities).toHaveLength(78);
    expect(JSON.stringify(identityOutput)).not.toContain('owner@example.com');
    expect(identityOutput.coverage[`${identityNode.repo}:artifacts`].omitted).toBe(1);
    expect(identityOutput.relationships.every((relationship) => (
      identityOutput.entities.some((entity) => entity.id === relationship.source)
      && identityOutput.entities.some((entity) => entity.id === relationship.target)
    ))).toBe(true);
  });

  it('drops an unsafe repository identity and its dependants without deriving or retaining it', () => {
    const input = structuredClone(baseline);
    const repository = input.nodes.find((node) => node.type === 'repo')!;
    const originalId = repository.id;
    repository.id = 'repo:owner@example.com';
    for (const edge of input.edges) {
      if (edge.source === originalId) edge.source = repository.id;
      if (edge.target === originalId) edge.target = repository.id;
    }

    expect(() => migrateV1(input)).not.toThrow();
    const value = migrateV1(input);
    expect(JSON.stringify(value)).not.toContain('owner@example.com');
    expect(value.entities.some((entity) => entity.type === 'repository' && entity.label === repository.label)).toBe(false);
    expect(value.relationships.every((relationship) => (
      value.entities.some((entity) => entity.id === relationship.source)
      && value.entities.some((entity) => entity.id === relationship.target)
    ))).toBe(true);
  });

  it.each(['repo', 'domain'] as const)(
    'cascades an unsafe %s label through dependent entities without dangling references',
    (type) => {
      const input = structuredClone(baseline);
      const parent = input.nodes.find((node) => node.type === type)!;
      parent.label = 'owner@example.com';
      expect(() => migrateV1(input)).not.toThrow();
      const value = migrateV1(input);
      expect(JSON.stringify(value)).not.toContain('owner@example.com');
      expect(value.entities.some((entity) => entity.sourceRef.endsWith(parent.id))).toBe(false);
      const ids = new Set(value.entities.map((entity) => entity.id));
      expect(value.relationships.every((relationship) => ids.has(relationship.source) && ids.has(relationship.target))).toBe(true);
    },
  );

  it('rejects unknown V1 types and missing relationship endpoints', () => {
    const unknownType = structuredClone(baseline) as typeof baseline & { nodes: Array<{ type: string }> };
    unknownType.nodes[0].type = 'branch';
    expect(() => migrateV1(unknownType)).toThrow(/unknown V1 entity type/i);

    const dangling = structuredClone(baseline);
    dangling.edges[0].target = 'missing:v1:endpoint';
    expect(() => migrateV1(dangling)).toThrow(/missing relationship endpoint/i);
  });
});

describe('Snapshot V2 schema and deterministic layouts', () => {
  it('publishes the exact frozen refresh scope V1 policy', () => {
    expect(Object.isFrozen(REFRESH_SCOPE_V1)).toBe(true);
    expect(REFRESH_SCOPE_V1).toEqual({
      version: 1,
      host: 'github.com',
      owner: 'fatalatra',
      maxRepositories: 200,
      defaultBranchOnly: true,
      commits: { pages: 20, perPage: 100 },
      issues: { pages: 10, perPage: 100 },
      pullRequests: { pages: 10, perPage: 100 },
      requestTimeoutMs: 30_000,
      retryCount: 1,
      retryDelayMs: 750,
      responseBytes: 32 * 1024 * 1024,
      overallTimeoutMs: 10 * 60_000,
      concurrency: 3,
    });
  });

  it.skipIf(!datasetAvailable)('validates the migrated snapshot and rejects unknown fields or incomplete layouts [needs GME_V1_DATASET]', () => {
    const value = migrateV1(baseline);
    expect(validateSnapshotV2(value)).toBe(value);

    const unknown = structuredClone(value) as SnapshotV2 & { rawPayload?: string };
    unknown.rawPayload = 'must not be retained';
    expect(() => validateSnapshotV2(unknown)).toThrow(/unknown field/i);

    const incomplete = structuredClone(value);
    delete incomplete.layouts.galaxy[incomplete.entities[0].id];
    expect(() => validateSnapshotV2(incomplete)).toThrow(/layout/i);
  });

  it.skipIf(!datasetAvailable)('rejects missing parents, illegal relationship tuples, and cross-repository evidence [needs GME_V1_DATASET]', () => {
    const missingParent = migrateV1(baseline);
    const artifact = missingParent.entities.find((entity) => entity.type === 'artifact')!;
    delete artifact.repositoryId;
    expect(() => validateSnapshotV2(missingParent)).toThrow(/repositoryId|parent/i);

    const illegalRelationship = migrateV1(baseline);
    illegalRelationship.relationships[0].type = 'activityOf';
    expect(() => validateSnapshotV2(illegalRelationship)).toThrow(/relationship|tuple/i);

    const selfRelated = migrateV1(baseline);
    const related = selfRelated.relationships.find((relationship) => relationship.type === 'related')!;
    related.target = related.source;
    expect(() => validateSnapshotV2(selfRelated)).toThrow(/relationship|tuple|self/i);

    const crossRepository = migrateV1(baseline);
    const bucket = crossRepository.entities.find((entity) => entity.type === 'activityBucket')!;
    const foreignEvent = crossRepository.entities.find((entity) => (
      ['commit', 'issue', 'pullRequest'].includes(entity.type)
      && entity.repositoryId !== bucket.repositoryId
    ))!;
    bucket.evidenceRefs = [foreignEvent.id];
    expect(() => validateSnapshotV2(crossRepository)).toThrow(/evidence|repository|month/i);
  });

  it.skipIf(!datasetAvailable)('produces complete stable Orbit, System, and Chronicle maps [needs GME_V1_DATASET]', () => {
    const value = migrateV1(baseline);
    const first = computeLayoutMaps(value.entities, value.relationships);
    const second = computeLayoutMaps(value.entities, value.relationships);
    const sortedIds = value.entities.map((entity) => entity.id).sort();

    expect(second).toEqual(first);
    for (const name of ['galaxy', 'blueprint', 'chronicle'] as const) {
      expect(Object.keys(first[name])).toEqual(sortedIds);
      for (const point of Object.values(first[name])) {
        expect(Number.isFinite(point.x)).toBe(true);
        expect(Number.isFinite(point.y)).toBe(true);
      }
    }
    const owner = value.entities.find((entity) => entity.type === 'owner')!;
    const domainPoints = value.entities
      .filter((entity) => entity.type === 'domain')
      .map((entity) => first.blueprint[entity.id]);

    expect(first.blueprint[owner.id]).toEqual({ x: 0, y: 0 });
    expect(new Set(domainPoints.map((point) => point.x))).toEqual(new Set([-560, 560]));
    expect(new Set(domainPoints.map((point) => point.y))).toEqual(new Set([-300, 300]));
    expect(domainPoints).toHaveLength(4);
  });

  it('keeps undated Chronicle children on their repository anchor and out of the time scale', () => {
    const entities: Entity[] = [
      { id: 'owner:a', type: 'owner', label: 'owner', confidence: 'confirmed', sourceRef: 'test:a' },
      { id: 'domain:b', type: 'domain', label: 'domain', confidence: 'confirmed', sourceRef: 'test:b', domainId: 'domain:b' },
      { id: 'repository:c', type: 'repository', label: 'repo', confidence: 'confirmed', sourceRef: 'test:c', domainId: 'domain:b' },
      { id: 'artifact:d', type: 'artifact', label: 'undated', confidence: 'confirmed', sourceRef: 'test:d', repositoryId: 'repository:c', domainId: 'domain:b' },
      { id: 'commit:e', type: 'commit', label: 'early', confidence: 'confirmed', sourceRef: 'test:e', repositoryId: 'repository:c', domainId: 'domain:b', timestamp: '2026-01-01T00:00:00.000Z' },
      { id: 'commit:f', type: 'commit', label: 'late', confidence: 'confirmed', sourceRef: 'test:f', repositoryId: 'repository:c', domainId: 'domain:b', timestamp: '2026-02-01T00:00:00.000Z' },
    ];
    const relationships: Relationship[] = [
      { id: 'relationship:1', source: 'owner:a', target: 'domain:b', type: 'contains', confidence: 'confirmed', sourceRef: 'test:1' },
      { id: 'relationship:2', source: 'domain:b', target: 'repository:c', type: 'contains', confidence: 'confirmed', sourceRef: 'test:2' },
      { id: 'relationship:3', source: 'repository:c', target: 'artifact:d', type: 'contains', confidence: 'confirmed', sourceRef: 'test:3' },
      { id: 'relationship:4', source: 'commit:e', target: 'repository:c', type: 'activityOf', confidence: 'confirmed', sourceRef: 'test:4' },
      { id: 'relationship:5', source: 'commit:f', target: 'repository:c', type: 'activityOf', confidence: 'confirmed', sourceRef: 'test:5' },
    ];

    const chronicle = computeLayoutMaps(entities, relationships).chronicle;
    expect(chronicle['commit:e'].x).toBe(-700);
    expect(chronicle['commit:f'].x).toBe(700);
    expect(chronicle['artifact:d'].x).toBe(chronicle['repository:c'].x);
    expect(chronicle['artifact:d'].y).toBe(chronicle['repository:c'].y);
  });
});
