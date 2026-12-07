import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createGraphExportService, exportSnapshotToRepo } from '../../src/main/services/graph-export';
import { convertGraphifyGraphDetailed } from '../../src/main/services/graphify-import';
import type { Entity, EntityType, Relationship, SnapshotV2 } from '../../src/shared/contracts';

const FIXED_TIME = '2026-07-18T03:15:00.000Z';
const FIXED_COMMIT = 'a'.repeat(40);

function entity(id: string, type: EntityType, label: string, extra: Partial<Entity> = {}): Entity {
  return {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: `source:${id}`,
    ...extra,
  };
}

function relationship(
  id: string,
  source: string,
  target: string,
  type: Relationship['type'],
  extra: Partial<Relationship> = {},
): Relationship {
  return {
    id,
    source,
    target,
    type,
    confidence: 'confirmed',
    sourceRef: `source:${id}`,
    ...extra,
  };
}

function tinySnapshot(): SnapshotV2 {
  const entities: Entity[] = [
    entity('owner:00000000000000000001', 'owner', 'fatalatra'),
    entity('domain:00000000000000000002', 'domain', 'Code'),
    entity('repository:00000000000000000003', 'repository', 'demo'),
    entity('file:00000000000000000004', 'file', 'main.ts', { path: 'src/main.ts' }),
    entity('file:00000000000000000005', 'file', 'lib.ts', { path: 'src/lib.ts' }),
    entity('commit:00000000000000000006', 'commit', 'fix: parser'),
  ];
  const relationships: Relationship[] = [
    relationship('relationship:0000000000000000000a', 'owner:00000000000000000001', 'domain:00000000000000000002', 'contains'),
    relationship('relationship:0000000000000000000b', 'repository:00000000000000000003', 'file:00000000000000000004', 'contains', { relation: 'contains' }),
    relationship('relationship:0000000000000000000c', 'file:00000000000000000004', 'file:00000000000000000005', 'references', { relation: 'imports_from' }),
    relationship('relationship:0000000000000000000d', 'file:00000000000000000004', 'commit:00000000000000000006', 'references', { confidence: 'inferred' }),
  ];
  return {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt: FIXED_TIME,
    sanitizerVersion: '2.0.0',
    entities,
    relationships,
    layouts: { galaxy: {}, blueprint: {}, chronicle: {} },
    coverage: {},
  };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'github-memory-explorer-graph-export-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function makeRepo(name = 'repo'): Promise<string> {
  const repo = path.join(root, name);
  await mkdir(path.join(repo, '.git'), { recursive: true });
  return repo;
}

const stubCommit = () => Promise.resolve(FIXED_COMMIT);

describe('exportSnapshotToRepo (P2.6 граф как файл: SnapshotV2 → .graphify/graph.json)', () => {
  it('writes .graphify/graph.json in graphify node-link format and updates .gitattributes', async () => {
    const repo = await makeRepo();
    const result = await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });

    expect(result.written).toContain(path.join(repo, '.graphify', 'graph.json'));
    expect(result.written).toContain(path.join(repo, '.gitattributes'));
    expect(result.bytes).toBeGreaterThan(0);

    const graph = JSON.parse(await readFile(path.join(repo, '.graphify', 'graph.json'), 'utf8')) as Record<string, unknown>;
    expect(graph.directed).toBe(false);
    expect(graph.multigraph).toBe(false);
    expect(graph.graph).toEqual({});
    expect(graph.hyperedges).toEqual([]);
    expect(graph.built_at_commit).toBe(FIXED_COMMIT);
    expect(Array.isArray(graph.nodes)).toBe(true);
    expect(Array.isArray(graph.links)).toBe(true);

    const attributes = await readFile(path.join(repo, '.gitattributes'), 'utf8');
    expect(attributes).toContain('.graphify/graph.json merge=union');
  });

  it('round-trips through convertGraphifyGraph with matching nodes/links/relations', async () => {
    const repo = await makeRepo();
    const snapshot = tinySnapshot();
    await exportSnapshotToRepo(snapshot, repo, { resolveHeadCommit: stubCommit });

    const graph = JSON.parse(await readFile(path.join(repo, '.graphify', 'graph.json'), 'utf8')) as unknown;
    const { stats } = convertGraphifyGraphDetailed(graph, { generatedAt: FIXED_TIME });

    expect(stats.nodes).toBe(snapshot.entities.length);
    expect(stats.edges).toBe(snapshot.relationships.length);
    expect(stats.skipped).toEqual({ nodes: 0, edges: 0 });
    expect(stats.relations).toEqual({ contains: 2, imports_from: 1, references: 1 });

    // Labels survive the round trip (ids are re-minted by the importer).
    const imported = convertGraphifyGraphDetailed(graph, { generatedAt: FIXED_TIME }).snapshot;
    const importedLabels = new Set(
      imported.entities
        .filter((candidate) => candidate.type === 'file' || candidate.type === 'module' || candidate.type === 'artifact')
        .map((candidate) => candidate.label),
    );
    for (const source of snapshot.entities) {
      expect(importedLabels.has(source.label)).toBe(true);
    }
    // Confidence mapping confirmed→EXTRACTED / inferred→INFERRED survives.
    const inferredEdges = imported.relationships.filter((candidate) => candidate.confidence === 'inferred');
    expect(inferredEdges).toHaveLength(1);
    expect(inferredEdges[0]!.relation).toBe('references');
  });

  it('is idempotent for .gitattributes (no duplicate merge=union lines)', async () => {
    const repo = await makeRepo();
    await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });
    const second = await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });

    const attributes = await readFile(path.join(repo, '.gitattributes'), 'utf8');
    const matches = attributes.split('\n').filter((line) => line.includes('merge=union'));
    expect(matches).toHaveLength(1);
    expect(second.written).not.toContain(path.join(repo, '.gitattributes'));
  });

  it('appends to an existing .gitattributes without a trailing newline', async () => {
    const repo = await makeRepo();
    await writeFile(path.join(repo, '.gitattributes'), '*.png binary', 'utf8');
    await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });

    const attributes = await readFile(path.join(repo, '.gitattributes'), 'utf8');
    expect(attributes).toBe('*.png binary\n.graphify/graph.json merge=union\n');
  });

  it('refuses a directory that is not a git repository', async () => {
    const notRepo = path.join(root, 'not-a-repo');
    await mkdir(notRepo, { recursive: true });
    await expect(
      exportSnapshotToRepo(tinySnapshot(), notRepo, { resolveHeadCommit: stubCommit }),
    ).rejects.toThrow(/not a git repository/u);
  });

  it('refuses a relative repoPath', async () => {
    await expect(
      exportSnapshotToRepo(tinySnapshot(), 'relative/repo', { resolveHeadCommit: stubCommit }),
    ).rejects.toThrow(/absolute/u);
  });

  it('leaves no temp files behind (atomic temp+rename)', async () => {
    const repo = await makeRepo();
    await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });
    const entries = await readdir(path.join(repo, '.graphify'));
    expect(entries).toEqual(['graph.json']);
  });

  it('produces byte-identical output regardless of entity/relationship order', async () => {
    const repoA = await makeRepo('repo-a');
    const repoB = await makeRepo('repo-b');
    const snapshot = tinySnapshot();
    const shuffled: SnapshotV2 = {
      ...snapshot,
      entities: [...snapshot.entities].reverse(),
      relationships: [...snapshot.relationships].reverse(),
    };
    const first = await exportSnapshotToRepo(snapshot, repoA, { resolveHeadCommit: stubCommit });
    const second = await exportSnapshotToRepo(shuffled, repoB, { resolveHeadCommit: stubCommit });

    const bytesA = await readFile(path.join(repoA, '.graphify', 'graph.json'));
    const bytesB = await readFile(path.join(repoB, '.graphify', 'graph.json'));
    expect(bytesA.equals(bytesB)).toBe(true);
    expect(second.bytes).toBe(first.bytes);
  });

  it('omits built_at_commit when the HEAD commit is unavailable', async () => {
    const repo = await makeRepo();
    await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: () => Promise.resolve(undefined) });
    const graph = JSON.parse(await readFile(path.join(repo, '.graphify', 'graph.json'), 'utf8')) as Record<string, unknown>;
    expect('built_at_commit' in graph).toBe(false);
  });

  it('serializes with sorted keys at every level', async () => {
    const repo = await makeRepo();
    await exportSnapshotToRepo(tinySnapshot(), repo, { resolveHeadCommit: stubCommit });
    const text = await readFile(path.join(repo, '.graphify', 'graph.json'), 'utf8');
    const graph = JSON.parse(text) as Record<string, unknown>;

    const topKeys = Object.keys(graph);
    expect(topKeys).toEqual([...topKeys].sort());
    const node = (graph.nodes as Record<string, unknown>[]).find((candidate) => candidate.source_file !== undefined);
    expect(node).toBeDefined();
    const nodeKeys = Object.keys(node!);
    expect(nodeKeys).toEqual([...nodeKeys].sort());
    // Byte-level check: keys appear in sorted order in the raw text too.
    expect(text.indexOf('"directed"')).toBeLessThan(text.indexOf('"graph"'));
    expect(text.indexOf('"hyperedges"')).toBeLessThan(text.indexOf('"links"'));
    expect(text.endsWith('\n')).toBe(true);
  });

  it('uses the real git lookup by default and still succeeds (commit omitted or resolved)', async () => {
    const repo = await makeRepo();
    // No git history in the fixture repo: the default resolver must not throw.
    const result = await exportSnapshotToRepo(tinySnapshot(), repo);
    expect(result.written).toContain(path.join(repo, '.graphify', 'graph.json'));
  });
});

describe('createGraphExportService (wiring seam for the integrator)', () => {
  it('loads the current snapshot from the repository and exports it', async () => {
    const repo = await makeRepo();
    const snapshot = tinySnapshot();
    const service = createGraphExportService({ snapshots: { loadCurrent: () => Promise.resolve(snapshot) } });
    const result = await service.exportToRepo(repo, { resolveHeadCommit: stubCommit });
    expect(result.written).toContain(path.join(repo, '.graphify', 'graph.json'));
    const graph = JSON.parse(await readFile(path.join(repo, '.graphify', 'graph.json'), 'utf8')) as Record<string, unknown>;
    expect((graph.nodes as unknown[]).length).toBe(snapshot.entities.length);
  });
});
