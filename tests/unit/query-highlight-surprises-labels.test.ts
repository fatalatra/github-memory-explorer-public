import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import { runQuery, type QueryRunResult } from '../../src/renderer/graph/query';
import { mapQueryOutcomeToHighlight } from '../../src/renderer/graph/query-highlight';
import type { Surprise, SurpriseStats } from '../../src/renderer/graph/surprises';

function makeSurprise(id: string, source: string, target: string, why: readonly string[]): Surprise {
  return Object.freeze({
    edge: Object.freeze({ id, source, target, type: 'references' }),
    score: 5,
    why,
  });
}

function makeStats(overrides?: Partial<SurpriseStats>): SurpriseStats {
  return {
    examined: 10,
    excludedStructural: 0,
    excludedDangling: 0,
    scored: 5,
    aboveThreshold: 3,
    returned: 3,
    ...overrides,
  };
}

function surprisesOutcome(surprises: readonly Surprise[], stats?: SurpriseStats): QueryRunResult {
  return {
    ok: true,
    kind: 'surprises',
    command: { kind: 'surprises', threshold: 4 },
    result: {
      surprises,
      stats: stats ?? makeStats({ aboveThreshold: surprises.length, returned: surprises.length }),
    },
  };
}

function labelResolver(labels: Readonly<Record<string, string>>): (entityId: string) => string | undefined {
  return (entityId) => labels[entityId];
}

describe('mapQueryOutcomeToHighlight: surprises notice endpoint labels', () => {
  it('resolves endpoint ids to labels for a single surprise', () => {
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(
        [makeSurprise('e-x', 'module:5fc7e9672304b4396306', 'module:1744cf7fcd1f4d325ef8', ['confidence EXTRACTED (+1)'])],
        makeStats({ aboveThreshold: 1, returned: 1 }),
      ),
      {
        resolveLabel: labelResolver({
          'module:5fc7e9672304b4396306': 'graph-view.ts',
          'module:1744cf7fcd1f4d325ef8': 'effects-types.ts',
        }),
      },
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '1 surprise · threshold 4\n'
      + '· graph-view.ts → effects-types.ts: confidence EXTRACTED (+1)',
    );
  });

  it('resolves labels across many surprises, keeping the top-3 preview cap', () => {
    const surprises = [1, 2, 3, 4].map((n) => makeSurprise(`e-${n}`, `s-${n}`, `t-${n}`, [`reason ${n}`]));
    const labels: Record<string, string> = {};
    for (const n of [1, 2, 3, 4]) {
      labels[`s-${n}`] = `source-${n}.ts`;
      labels[`t-${n}`] = `target-${n}.ts`;
    }
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(surprises, makeStats({ aboveThreshold: 4, returned: 4 })),
      { resolveLabel: labelResolver(labels) },
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '4 surprises · threshold 4\n'
      + '· source-1.ts → target-1.ts: reason 1\n'
      + '· source-2.ts → target-2.ts: reason 2\n'
      + '· source-3.ts → target-3.ts: reason 3',
    );
  });

  it('keeps the raw id when the resolver has no label for an endpoint', () => {
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(
        [makeSurprise('e-x', 'f-a', 'f-b', ['confidence INFERRED (+2)'])],
        makeStats({ aboveThreshold: 1, returned: 1 }),
      ),
      { resolveLabel: labelResolver({ 'f-a': 'a.ts' }) },
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '1 surprise · threshold 4\n'
      + '· a.ts → f-b: confidence INFERRED (+2)',
    );
  });

  it('keeps the raw id when the resolved label is blank', () => {
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(
        [makeSurprise('e-x', 'f-a', 'f-b', ['confidence INFERRED (+2)'])],
        makeStats({ aboveThreshold: 1, returned: 1 }),
      ),
      { resolveLabel: labelResolver({ 'f-a': '   ', 'f-b': 'b.ts' }) },
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '1 surprise · threshold 4\n'
      + '· f-a → b.ts: confidence INFERRED (+2)',
    );
  });

  it('truncates overlong labels at the 120-char line cap with an ellipsis', () => {
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(
        [makeSurprise('e-x', 'f-a', 'f-b', ['confidence EXTRACTED (+1)'])],
        makeStats({ aboveThreshold: 1, returned: 1 }),
      ),
      { resolveLabel: labelResolver({ 'f-a': `${'very-long-directory/'.repeat(8)}graph-view.ts`, 'f-b': 'b.ts' }) },
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    const lines = mapping.notice!.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toHaveLength(120);
    expect(lines[1]!.endsWith('…')).toBe(true);
  });

  it('is deterministic across repeated mappings with the same resolver', () => {
    const outcome = surprisesOutcome(
      [makeSurprise('e-x', 'f-a', 'f-b', ['confidence EXTRACTED (+1)'])],
      makeStats({ aboveThreshold: 1, returned: 1 }),
    );
    const options = { resolveLabel: labelResolver({ 'f-a': 'a.ts', 'f-b': 'b.ts' }) };
    expect(mapQueryOutcomeToHighlight(outcome, options)).toEqual(mapQueryOutcomeToHighlight(outcome, options));
  });
});

// ---------------------------------------------------------------------------
// End-to-end: the palette wiring resolves labels from the snapshot entity map
// exactly like App.tsx does (entityById.get(id)?.label).
// ---------------------------------------------------------------------------

function makeGraph(): MemoryGraph {
  return new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
    type: 'directed',
    multi: true,
    allowSelfLoops: false,
  });
}

function addNode(graph: MemoryGraph, id: string, label: string, type: EntityType = 'file'): void {
  graph.addNode(id, {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: 'test',
    x: 0,
    y: 0,
    size: 1,
    color: '#ffffff',
  });
}

function addEdge(
  graph: MemoryGraph,
  id: string,
  source: string,
  target: string,
  type: Relationship['type'] = 'references',
  confidence?: Relationship['confidence'],
): void {
  graph.addDirectedEdgeWithKey(id, source, target, {
    id,
    source,
    target,
    type,
    confidence: confidence ?? 'confirmed',
    sourceRef: 'test',
    size: 0.3,
    color: '#ffffff',
  });
}

/** Cross-repository inferred reference (score 4 = default threshold). */
function surpriseGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'r-1', 'Repo One', 'repository');
  addNode(graph, 'r-2', 'Repo Two', 'repository');
  addNode(graph, 'f-a', 'a.ts');
  addNode(graph, 'f-a2', 'a2.ts');
  addNode(graph, 'f-b', 'b.ts');
  addEdge(graph, 'e-c-1', 'r-1', 'f-a', 'contains');
  addEdge(graph, 'e-c-2', 'r-2', 'f-b', 'contains');
  addEdge(graph, 'e-c-3', 'r-1', 'f-a2', 'contains');
  addEdge(graph, 'e-x', 'f-a', 'f-b', 'references', 'inferred');
  addEdge(graph, 'e-y', 'f-a', 'f-a2');
  return graph;
}

describe('mapQueryOutcomeToHighlight: surprises notice labels end-to-end', () => {
  it('resolves real graph labels through the App-style entity label lookup', () => {
    const graph = surpriseGraph();
    const mapping = mapQueryOutcomeToHighlight(runQuery(graph, 'surprises'), {
      resolveLabel: (entityId) => (graph.hasNode(entityId) ? graph.getNodeAttribute(entityId, 'label') : undefined),
    });
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '1 surprise · threshold 4\n'
      + '· a.ts → b.ts: confidence INFERRED (+2)',
    );
  });
});
