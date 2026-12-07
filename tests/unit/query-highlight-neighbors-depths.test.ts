import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import { toImmutableReadonlySet, type GraphNeighborhood } from '../../src/renderer/graph/neighborhood';
import { runQuery, type QueryRunResult } from '../../src/renderer/graph/query';
import { mapQueryOutcomeToHighlight } from '../../src/renderer/graph/query-highlight';

type RelationshipType = Relationship['type'];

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
  type: RelationshipType = 'references',
): void {
  graph.addDirectedEdgeWithKey(id, source, target, {
    id,
    source,
    target,
    type,
    confidence: 'confirmed',
    sourceRef: 'test',
    size: 0.3,
    color: '#ffffff',
  });
}

/**
 * seed --e-1--> mid --e-2--> leaf (two BFS levels from "seed"), plus
 * side --e-3--> seed (an inbound first-level neighbor).
 */
function twoLevelGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'seed', 'Seed');
  addNode(graph, 'mid', 'Mid');
  addNode(graph, 'leaf', 'Leaf');
  addNode(graph, 'side', 'Side');
  addEdge(graph, 'e-1', 'seed', 'mid');
  addEdge(graph, 'e-2', 'mid', 'leaf');
  addEdge(graph, 'e-3', 'side', 'seed');
  return graph;
}

describe('mapQueryOutcomeToHighlight: neighbors depth grading', () => {
  it('maps neighborhood depths like affected (0 = seed)', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(twoLevelGraph(), 'neighbors Seed 2'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('neighbors');
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['leaf', 'mid', 'seed', 'side']);
    expect([...mapping.highlight.edgeIds].sort()).toEqual(['e-1', 'e-2', 'e-3']);
    expect(mapping.highlight.depths?.get('seed')).toBe(0);
    expect(mapping.highlight.depths?.get('mid')).toBe(1);
    expect(mapping.highlight.depths?.get('side')).toBe(1);
    expect(mapping.highlight.depths?.get('leaf')).toBe(2);
  });

  it('stays a uniform accent for neighborhood results without depths (backward compatible)', () => {
    const legacy: GraphNeighborhood = Object.freeze({
      nodeIds: toImmutableReadonlySet(['seed', 'mid']),
      edgeIds: toImmutableReadonlySet(['e-1']),
    });
    const outcome: QueryRunResult = {
      ok: true,
      kind: 'neighbors',
      command: { kind: 'neighbors', targetId: 'seed', depth: 1 },
      result: legacy,
    };
    const mapping = mapQueryOutcomeToHighlight(outcome);
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('neighbors');
    expect(mapping.highlight.depths).toBeUndefined();
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['mid', 'seed']);
  });
});
