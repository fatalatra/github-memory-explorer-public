import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import {
  buildPaletteQueryPreview,
  detectQueryKeyword,
  summarizeQueryCommand,
} from '../../src/renderer/app/palette-query';
import {
  CYCLES_QUERY_MAX_LENGTH_BOUND,
  parseQuery,
  runQuery,
} from '../../src/renderer/graph/query';
import {
  mapCycleToHighlight,
  mapQueryOutcomeToHighlight,
} from '../../src/renderer/graph/query-highlight';

type RelationshipType = Relationship['type'];

function makeGraph(): MemoryGraph {
  return new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
    type: 'directed',
    multi: true,
    allowSelfLoops: false,
  });
}

interface NodeExtras {
  readonly path?: string;
}

function addNode(graph: MemoryGraph, id: string, label: string, type: EntityType = 'file', extras?: NodeExtras): void {
  graph.addNode(id, {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: 'test',
    ...(extras?.path === undefined ? {} : { path: extras.path }),
    x: 0,
    y: 0,
    size: 1,
    color: '#ffffff',
  });
}

interface EdgeExtras {
  readonly confidence?: Relationship['confidence'];
  readonly relation?: string;
}

function addEdge(
  graph: MemoryGraph,
  id: string,
  source: string,
  target: string,
  type: RelationshipType = 'references',
  extras?: EdgeExtras,
): void {
  graph.addDirectedEdgeWithKey(id, source, target, {
    id,
    source,
    target,
    type,
    confidence: extras?.confidence ?? 'confirmed',
    sourceRef: 'test',
    ...(extras?.relation === undefined ? {} : { relation: extras.relation }),
    size: 0.3,
    color: '#ffffff',
  });
}

/**
 * Files a.ts/b.ts form a 2-cycle through import edges. Decoys: a parallel
 * non-import edge between the same files and a relation-less native edge.
 */
function importCycleGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'f-a', 'a.ts', 'file', { path: 'src/a.ts' });
  addNode(graph, 'f-b', 'b.ts', 'file', { path: 'src/b.ts' });
  addNode(graph, 'f-c', 'c.ts', 'file', { path: 'src/c.ts' });
  addEdge(graph, 'e-ab', 'f-a', 'f-b', 'references', { relation: 'imports' });
  addEdge(graph, 'e-ba', 'f-b', 'f-a', 'references', { relation: 'imports_from' });
  addEdge(graph, 'e-ab-calls', 'f-a', 'f-b', 'references', { relation: 'calls' });
  addEdge(graph, 'e-ac', 'f-a', 'f-c', 'references');
  return graph;
}

/** importCycleGraph plus a 3-cycle a.ts → b.ts → c.ts → a.ts. */
function nestedCycleGraph(): MemoryGraph {
  const graph = importCycleGraph();
  addEdge(graph, 'e-bc', 'f-b', 'f-c', 'references', { relation: 'imports' });
  addEdge(graph, 'e-ca', 'f-c', 'f-a', 'references', { relation: 'imports' });
  return graph;
}

/**
 * An inferred cross-repository reference (score 4 = default threshold) plus a
 * confirmed same-repository reference (score 1, below the default).
 */
function surpriseGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'r-1', 'Repo One', 'repository');
  addNode(graph, 'r-2', 'Repo Two', 'repository');
  addNode(graph, 'f-a', 'a.ts', 'file', { path: 'src/a.ts' });
  addNode(graph, 'f-a2', 'a2.ts', 'file', { path: 'src/a2.ts' });
  addNode(graph, 'f-b', 'b.ts', 'file', { path: 'src/b.ts' });
  addEdge(graph, 'e-c-1', 'r-1', 'f-a', 'contains');
  addEdge(graph, 'e-c-2', 'r-2', 'f-b', 'contains');
  addEdge(graph, 'e-c-3', 'r-1', 'f-a2', 'contains');
  addEdge(graph, 'e-x', 'f-a', 'f-b', 'references', { confidence: 'inferred' });
  addEdge(graph, 'e-y', 'f-a', 'f-a2', 'references');
  return graph;
}

describe('parseQuery: cycles', () => {
  it('parses a bare "cycles" with the default length bound', () => {
    expect(parseQuery(makeGraph(), 'cycles')).toEqual({
      ok: true,
      command: { kind: 'cycles', lengthBound: 5 },
    });
  });

  it('parses an explicit length bound, case-insensitively', () => {
    expect(parseQuery(makeGraph(), 'cycles 3')).toEqual({
      ok: true,
      command: { kind: 'cycles', lengthBound: 3 },
    });
    expect(parseQuery(makeGraph(), 'CYCLES 2')).toEqual({
      ok: true,
      command: { kind: 'cycles', lengthBound: 2 },
    });
  });

  it('rejects malformed bounds as syntax errors, never as entity lookups', () => {
    const graph = makeGraph();
    expect(parseQuery(graph, 'cycles 0')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'cycles 2.5')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'cycles alpha')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'cycles 3 extra')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, `cycles ${CYCLES_QUERY_MAX_LENGTH_BOUND + 1}`))
      .toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, `cycles ${CYCLES_QUERY_MAX_LENGTH_BOUND}`)).toMatchObject({ ok: true });
  });
});

describe('parseQuery: surprises', () => {
  it('parses a bare "surprises" with the default threshold', () => {
    expect(parseQuery(makeGraph(), 'surprises')).toEqual({
      ok: true,
      command: { kind: 'surprises', threshold: 4 },
    });
  });

  it('parses explicit integer and decimal thresholds, case-insensitively', () => {
    expect(parseQuery(makeGraph(), 'surprises 2')).toEqual({
      ok: true,
      command: { kind: 'surprises', threshold: 2 },
    });
    expect(parseQuery(makeGraph(), 'Surprises 2.5')).toEqual({
      ok: true,
      command: { kind: 'surprises', threshold: 2.5 },
    });
  });

  it('rejects malformed thresholds as syntax errors', () => {
    const graph = makeGraph();
    expect(parseQuery(graph, 'surprises -1')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'surprises abc')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'surprises 2 x')).toMatchObject({ ok: false, reason: 'syntax' });
  });
});

describe('detectQueryKeyword: analytics commands', () => {
  it('detects cycles and surprises case-insensitively, bare or with operands', () => {
    expect(detectQueryKeyword('cycles')).toBe('cycles');
    expect(detectQueryKeyword('CYCLES 3')).toBe('cycles');
    expect(detectQueryKeyword('  cycles 2')).toBe('cycles');
    expect(detectQueryKeyword('surprises')).toBe('surprises');
    expect(detectQueryKeyword('Surprises 2')).toBe('surprises');
  });

  it('ignores lookalike prefixes and plain search text', () => {
    expect(detectQueryKeyword('cyclical')).toBeNull();
    expect(detectQueryKeyword('surprise')).toBeNull();
    expect(detectQueryKeyword('surprises2')).toBeNull();
    expect(detectQueryKeyword('import cycles')).toBeNull();
  });
});

describe('palette previews for analytics commands', () => {
  it('summarizes cycles and surprises commands', () => {
    expect(summarizeQueryCommand({ kind: 'cycles', lengthBound: 5 }))
      .toBe('Import cycles up to length 5');
    expect(summarizeQueryCommand({ kind: 'cycles', lengthBound: 2 }))
      .toBe('Import cycles up to length 2');
    expect(summarizeQueryCommand({ kind: 'surprises', threshold: 4 }))
      .toBe('Surprising connections, score ≥ 4');
    expect(summarizeQueryCommand({ kind: 'surprises', threshold: 2.5 }))
      .toBe('Surprising connections, score ≥ 2.5');
  });

  it('previews ready analytics queries without any entity resolution', () => {
    const graph = makeGraph();
    expect(buildPaletteQueryPreview(graph, 'cycles')).toEqual({
      status: 'ready',
      summary: 'Import cycles up to length 5',
    });
    expect(buildPaletteQueryPreview(graph, 'surprises 3')).toEqual({
      status: 'ready',
      summary: 'Surprising connections, score ≥ 3',
    });
  });

  it('reports syntax failures as hint text', () => {
    const preview = buildPaletteQueryPreview(makeGraph(), 'cycles nope');
    expect(preview?.status).toBe('error');
    if (preview?.status === 'error') expect(preview.message).toContain('cycles expects');
  });
});

describe('runQuery: cycles', () => {
  it('runs the import-cycle analysis over the graph snapshot data', () => {
    const outcome = runQuery(importCycleGraph(), 'cycles');
    expect(outcome).toMatchObject({ ok: true, kind: 'cycles' });
    if (!outcome.ok || outcome.kind !== 'cycles') return;
    expect(outcome.result.cycles).toHaveLength(1);
    const [cycle] = outcome.result.cycles;
    expect(cycle?.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(cycle?.length).toBe(2);
    expect(cycle?.edges.map((edge) => edge.id)).toEqual(['e-ab', 'e-ba']);
    expect(outcome.result.stats).toMatchObject({
      filesWithImports: 2,
      importEdges: 2,
      cyclesFound: 1,
      truncated: false,
    });
  });

  it('honors the length bound operand', () => {
    const shallow = runQuery(nestedCycleGraph(), 'cycles 2');
    if (!shallow.ok || shallow.kind !== 'cycles') throw new Error('expected a cycles outcome');
    expect(shallow.result.cycles.map((cycle) => [...cycle.files])).toEqual([['src/a.ts', 'src/b.ts']]);

    const deep = runQuery(nestedCycleGraph(), 'cycles 3');
    if (!deep.ok || deep.kind !== 'cycles') throw new Error('expected a cycles outcome');
    expect(deep.result.cycles.map((cycle) => [...cycle.files])).toEqual([
      ['src/a.ts', 'src/b.ts'],
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    ]);
  });
});

describe('runQuery: surprises', () => {
  it('scores edges and returns the surprises with stats', () => {
    const outcome = runQuery(surpriseGraph(), 'surprises');
    expect(outcome).toMatchObject({ ok: true, kind: 'surprises' });
    if (!outcome.ok || outcome.kind !== 'surprises') return;
    expect(outcome.result.surprises.map((surprise) => surprise.edge.id)).toEqual(['e-x']);
    expect(outcome.result.surprises[0]?.score).toBe(4);
    expect(outcome.result.surprises[0]?.why.join(' ')).toContain('cross-repository');
    expect(outcome.result.stats).toMatchObject({
      examined: 5,
      excludedStructural: 3,
      scored: 2,
      aboveThreshold: 1,
      returned: 1,
    });
  });

  it('honors the threshold operand', () => {
    const outcome = runQuery(surpriseGraph(), 'surprises 1');
    if (!outcome.ok || outcome.kind !== 'surprises') throw new Error('expected a surprises outcome');
    expect(outcome.result.surprises.map((surprise) => surprise.edge.id)).toEqual(['e-x', 'e-y']);
    expect(outcome.result.stats.aboveThreshold).toBe(2);
  });
});

describe('mapQueryOutcomeToHighlight: cycles', () => {
  it('returns the cycle list for the palette instead of a highlight', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(importCycleGraph(), 'cycles'));
    expect(mapping.status).toBe('cycles');
    if (mapping.status !== 'cycles') return;
    expect(mapping.analysis.cycles).toHaveLength(1);
    expect(mapping.analysis.stats.cyclesFound).toBe(1);
  });

  it('notices when no import cycles exist', () => {
    expect(mapQueryOutcomeToHighlight(runQuery(makeGraph(), 'cycles')))
      .toEqual({ status: 'notice', message: 'No import cycles.' });
  });

  it('maps a picked cycle to exactly its own edges — never the induced subgraph', () => {
    const outcome = runQuery(importCycleGraph(), 'cycles');
    if (!outcome.ok || outcome.kind !== 'cycles') throw new Error('expected a cycles outcome');
    const [cycle] = outcome.result.cycles;
    const highlight = mapCycleToHighlight(cycle!);
    expect(highlight.kind).toBe('cycles');
    expect([...highlight.edgeIds].sort()).toEqual(['e-ab', 'e-ba']);
    // The parallel non-import decoy between the same files stays out.
    expect(highlight.edgeIds.has('e-ab-calls')).toBe(false);
    expect([...highlight.nodeIds].sort()).toEqual(['f-a', 'f-b']);
    expect(highlight.depths).toBeUndefined();
    expect(Object.isFrozen(highlight)).toBe(true);
  });
});

describe('mapQueryOutcomeToHighlight: surprises', () => {
  it('maps surprises to an edge-set highlight with a stats notice', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(surpriseGraph(), 'surprises'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('surprises');
    expect([...mapping.highlight.edgeIds]).toEqual(['e-x']);
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['f-a', 'f-b']);
    expect(mapping.highlight.depths).toBeUndefined();
    expect(mapping.notice).toBe('1 surprise · threshold 4\n· f-a → f-b: confidence INFERRED (+2)');
  });

  it('pluralizes the notice and reports truncation against the pre-limit total', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(surpriseGraph(), 'surprises 1'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '2 surprises · threshold 1\n'
      + '· f-a → f-b: confidence INFERRED (+2)\n'
      + '· f-a → f-a2: confidence EXTRACTED (+1)',
    );
    expect([...mapping.highlight.edgeIds].sort()).toEqual(['e-x', 'e-y']);
  });

  it('notices when nothing scores at or above the threshold', () => {
    expect(mapQueryOutcomeToHighlight(runQuery(makeGraph(), 'surprises')))
      .toEqual({ status: 'notice', message: 'No surprises at threshold 4.' });
    expect(mapQueryOutcomeToHighlight(runQuery(surpriseGraph(), 'surprises 9')))
      .toEqual({ status: 'notice', message: 'No surprises at threshold 9.' });
  });
});
