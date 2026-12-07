import { describe, expect, it } from 'vitest';

import {
  convertGraphifyGraph,
  convertGraphifyGraphDetailed,
} from '../../src/main/services/graphify-import';
import type { Entity } from '../../src/shared/contracts';
import { assertSafeSnapshot } from '../../src/shared/safety';
import { validateSnapshotV2 } from '../../src/shared/schema';

const FIXED_TIME = '2026-07-18T03:15:00.000Z';

function codeFileNode(id: string, label: string, sourceFile: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    label,
    file_type: 'code',
    source_file: sourceFile,
    source_location: 'L1',
    _origin: 'ast',
    community: 7,
    community_name: 'Community 7',
    norm_label: label.toLowerCase(),
    ...extra,
  };
}

function link(
  source: string,
  target: string,
  relation: string,
  confidence = 'EXTRACTED',
  extra: Record<string, unknown> = {},
) {
  return {
    source,
    target,
    relation,
    confidence,
    confidence_score: confidence === 'EXTRACTED' ? 1 : 0.5,
    weight: 1,
    source_file: 'src/main.ts',
    source_location: 'L3',
    _origin: 'ast',
    ...extra,
  };
}

function tinyGraph() {
  return {
    directed: true,
    multigraph: false,
    graph: {},
    nodes: [
      codeFileNode('src_main', 'main.ts', 'src/main.ts'),
      codeFileNode('src_main_boot', 'boot()', 'src/main.ts', { source_location: 'L3' }),
      codeFileNode('src_lib', 'lib.ts', 'src/lib.ts'),
      codeFileNode('src_lib_helper', 'helper', 'src/lib.ts', { source_location: 'L9' }),
      codeFileNode('docs_readme', 'README.md', 'README.md', { file_type: 'doc' }),
    ],
    links: [
      link('src_main', 'src_main_boot', 'contains'),
      link('src_main', 'src_lib', 'imports_from'),
      link('src_main_boot', 'src_lib_helper', 'calls'),
      link('src_main_boot', 'src_lib_helper', 'indirect_call', 'INFERRED', { source_location: 'L5' }),
      link('src_lib', 'docs_readme', 'references'),
    ],
    hyperedges: [],
    built_at_commit: 'deadbeef'.repeat(5),
  };
}

function entityById(entities: readonly Entity[], idFragment: (entity: Entity) => boolean): Entity {
  const found = entities.find(idFragment);
  if (!found) throw new Error('entity not found');
  return found;
}

describe('convertGraphifyGraph (P1.1 offline graph.json → SnapshotV2)', () => {
  it('converts a valid graph into a snapshot that passes the sanitizer gate', () => {
    const { snapshot, stats } = convertGraphifyGraphDetailed(tinyGraph(), { generatedAt: FIXED_TIME });

    expect(validateSnapshotV2(snapshot)).toBe(snapshot);
    const accepted = assertSafeSnapshot(snapshot);
    expect(Buffer.isBuffer(accepted)).toBe(true);
    expect(stats.nodes).toBe(5);
    expect(stats.edges).toBe(5);
    expect(stats.skipped).toEqual({ nodes: 0, edges: 0 });
    // 5 imported + owner/domain/repository skeleton
    expect(snapshot.entities).toHaveLength(8);
    // 5 imported + 2 skeleton + 2 structural repository→file contains
    expect(snapshot.relationships).toHaveLength(9);
  });

  it("hard-pins owner to 'fatalatra' with exactly one owner entity", () => {
    const snapshot = convertGraphifyGraph(tinyGraph(), { generatedAt: FIXED_TIME });
    expect(snapshot.owner).toBe('fatalatra');
    expect(snapshot.entities.filter((entity) => entity.type === 'owner')).toHaveLength(1);
  });

  it('maps node kinds, relations, confidence and provenance deterministically', () => {
    const { snapshot, stats } = convertGraphifyGraphDetailed(tinyGraph(), { generatedAt: FIXED_TIME });

    const fileEntity = entityById(snapshot.entities, (entity) => entity.label === 'main.ts');
    const symbolEntity = entityById(snapshot.entities, (entity) => entity.label === 'boot()');
    const docEntity = entityById(snapshot.entities, (entity) => entity.label === 'README.md');
    expect(fileEntity.type).toBe('file');
    expect(symbolEntity.type).toBe('module');
    expect(docEntity.type).toBe('artifact');
    expect(fileEntity.path).toBe('src/main.ts');
    expect(fileEntity.confidence).toBe('confirmed');
    expect(fileEntity.summary).toContain('Community 7');

    const imported = snapshot.relationships.filter((relationship) => (
      !relationship.id.startsWith('relationship:') ? false : true
    ));
    // graphify contains (file→symbol) is not a legal SnapshotV2 contains tuple
    const containsEdge = snapshot.relationships.find((relationship) => (
      relationship.source === fileEntity.id && relationship.target === symbolEntity.id
    ));
    expect(containsEdge?.type).toBe('references');
    expect(containsEdge?.confidence).toBe('confirmed');
    expect(stats.containsAsReferences).toBe(1);

    const callsEdge = snapshot.relationships.find((relationship) => (
      relationship.source === symbolEntity.id
      && relationship.target === entityById(snapshot.entities, (entity) => entity.label === 'helper').id
      && relationship.confidence === 'confirmed'
    ));
    expect(callsEdge?.type).toBe('references');

    const inferredEdge = snapshot.relationships.find((relationship) => (
      relationship.source === symbolEntity.id && relationship.confidence === 'inferred'
    ));
    expect(inferredEdge?.type).toBe('references');

    for (const relationship of imported) {
      expect(relationship.sourceRef).toMatch(/^source:[a-f0-9]{20}$/u);
      expect(relationship.id).toMatch(/^relationship:[a-f0-9]{20}$/u);
    }
    expect(stats.relations).toEqual({
      contains: 1,
      imports_from: 1,
      calls: 1,
      indirect_call: 1,
      references: 1,
    });
    // parallel edges (calls + indirect_call between the same endpoints) are kept
    expect(new Set(snapshot.relationships.map((relationship) => relationship.id)).size)
      .toBe(snapshot.relationships.length);
  });

  it('keeps graphify contains as contains when the tuple is legal (module→file)', () => {
    const graph = tinyGraph();
    graph.links = [link('src_main_boot', 'src_main', 'contains')];
    const { snapshot, stats } = convertGraphifyGraphDetailed(graph, { generatedAt: FIXED_TIME });
    const symbol = entityById(snapshot.entities, (entity) => entity.label === 'boot()');
    const file = entityById(snapshot.entities, (entity) => entity.label === 'main.ts');
    const edge = snapshot.relationships.find((relationship) => (
      relationship.source === symbol.id && relationship.target === file.id
    ));
    expect(edge?.type).toBe('contains');
    expect(stats.containsAsReferences).toBe(0);
    expect(assertSafeSnapshot(snapshot)).toBeInstanceOf(Buffer);
  });

  it('rejects structurally broken inputs with explicit errors', () => {
    expect(() => convertGraphifyGraph(null)).toThrow(/must be a JSON object/u);
    expect(() => convertGraphifyGraph({ links: [] })).toThrow(/nodes array/u);
    expect(() => convertGraphifyGraph({ nodes: [], edges: [] })).toThrow(/'links', not 'edges'/u);
    expect(() => convertGraphifyGraph({ nodes: [], links: {} })).toThrow(/links array/u);
  });

  it('skips malformed nodes/edges loudly instead of corrupting output', () => {
    const graph = tinyGraph();
    graph.nodes.push(
      { label: 'no-id.ts' } as never,
      codeFileNode('src_main', 'main.ts', 'src/main.ts'), // duplicate id
    );
    graph.links.push(
      { target: 'src_lib', relation: 'calls' } as never, // missing source
      link('src_main', 'ghost_node', 'calls'), // unknown endpoint
      link('src_main', 'src_main', 'calls'), // self-loop
      link('src_main', 'src_lib', 'imports_from'), // exact duplicate
    );
    const { snapshot, stats } = convertGraphifyGraphDetailed(graph, { generatedAt: FIXED_TIME });
    expect(stats.skipped.nodes).toBe(2);
    expect(stats.skipped.edges).toBe(4);
    expect(stats.nodes).toBe(5);
    expect(stats.edges).toBe(5);
    expect(assertSafeSnapshot(snapshot)).toBeInstanceOf(Buffer);
  });

  it('is deterministic: two runs over the same input produce identical snapshots', () => {
    const first = convertGraphifyGraph(tinyGraph(), { generatedAt: FIXED_TIME });
    const second = convertGraphifyGraph(tinyGraph(), { generatedAt: FIXED_TIME });
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('tolerates an empty graph (zero-node files are normal graphify output)', () => {
    const { snapshot, stats } = convertGraphifyGraphDetailed(
      { directed: true, multigraph: false, graph: {}, nodes: [], links: [], hyperedges: [] },
      { generatedAt: FIXED_TIME },
    );
    expect(stats.nodes).toBe(0);
    expect(stats.edges).toBe(0);
    expect(snapshot.entities).toHaveLength(3);
    expect(snapshot.relationships).toHaveLength(2);
    expect(assertSafeSnapshot(snapshot)).toBeInstanceOf(Buffer);
  });

  it('ignores hyperedges and the untrusted built_at_commit stamp', () => {
    const graph = tinyGraph();
    (graph as Record<string, unknown>).hyperedges = [{ id: 'h1', members: ['src_main'] }];
    const snapshot = convertGraphifyGraph(graph, { generatedAt: FIXED_TIME });
    expect(snapshot.entities.some((entity) => entity.sha !== undefined)).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain('deadbeef');
    expect(assertSafeSnapshot(snapshot)).toBeInstanceOf(Buffer);
  });

  it('replaces sanitizer-hostile labels with a safe fallback instead of failing', () => {
    const graph = tinyGraph();
    graph.nodes[1] = codeFileNode('src_main_boot', 'vpn', 'src/main.ts'); // forbidden word as label
    const { snapshot, stats } = convertGraphifyGraphDetailed(graph, { generatedAt: FIXED_TIME });
    expect(stats.sanitizedLabels).toBe(1);
    const entity = entityById(snapshot.entities, (candidate) => candidate.path === 'src/main.ts'
      && candidate.type === 'module');
    expect(entity.label).toMatch(/^graphify-[a-j]{12}$/u);
    expect(assertSafeSnapshot(snapshot)).toBeInstanceOf(Buffer);
  });

  it('diagnoses the snapshot size ceiling instead of writing oversized output', () => {
    const nodes = [];
    for (let index = 0; index < 70_000; index += 1) {
      nodes.push(codeFileNode(
        `pkg_mod${index}`,
        `mod${index}.ts`,
        `pkg/sub/dir/with/a/rather/long/path/mod${index}.ts`,
        { community: index % 64 },
      ));
    }
    const huge = { directed: true, multigraph: false, graph: {}, nodes, links: [], hyperedges: [] };
    const snapshot = convertGraphifyGraph(huge, { generatedAt: FIXED_TIME });
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/exceeds/u);
  }, 30_000);
});
