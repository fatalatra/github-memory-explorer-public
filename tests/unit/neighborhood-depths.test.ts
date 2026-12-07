import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import { getNeighborhood } from '../../src/renderer/graph/neighborhood';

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

describe('getNeighborhood depths', () => {
  it('assigns 0 to the seed and BFS distances across two levels', () => {
    const hood = getNeighborhood(twoLevelGraph(), 'seed', 2);
    expect(hood.depths?.get('seed')).toBe(0);
    expect(hood.depths?.get('mid')).toBe(1);
    expect(hood.depths?.get('side')).toBe(1);
    expect(hood.depths?.get('leaf')).toBe(2);
  });

  it('covers every visited node and nothing else', () => {
    const hood = getNeighborhood(twoLevelGraph(), 'seed', 2);
    expect(hood.depths?.size).toBe(hood.nodeIds.size);
    for (const id of hood.nodeIds) expect(hood.depths?.has(id)).toBe(true);
  });

  it('respects the depth limit', () => {
    const hood = getNeighborhood(twoLevelGraph(), 'seed', 1);
    expect([...hood.nodeIds].sort()).toEqual(['mid', 'seed', 'side']);
    expect(hood.depths?.get('leaf')).toBeUndefined();
    expect(hood.depths?.size).toBe(3);
  });

  it('walks the whole component at depth all', () => {
    const hood = getNeighborhood(twoLevelGraph(), 'seed', 'all');
    expect(hood.depths?.size).toBe(4);
    expect(hood.depths?.get('leaf')).toBe(2);
  });

  it('keeps node/edge sets identical to the pre-depths behavior (backward compatible)', () => {
    const hood = getNeighborhood(twoLevelGraph(), 'seed', 2);
    expect([...hood.nodeIds].sort()).toEqual(['leaf', 'mid', 'seed', 'side']);
    expect([...hood.edgeIds].sort()).toEqual(['e-1', 'e-2', 'e-3']);
  });
});
