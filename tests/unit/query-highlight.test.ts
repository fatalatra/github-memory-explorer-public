import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import { runQuery } from '../../src/renderer/graph/query';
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
 * owner --e-1--> middle --e-2--> leaf, plus isolated node "solo".
 * dep --e-3--> owner makes "dep" a dependent of "owner".
 */
function seedGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'owner', 'Owner', 'repository');
  addNode(graph, 'middle', 'Middle');
  addNode(graph, 'leaf', 'Leaf');
  addNode(graph, 'dep', 'Dependent');
  addNode(graph, 'solo', 'Solo');
  addEdge(graph, 'e-1', 'owner', 'middle');
  addEdge(graph, 'e-2', 'middle', 'leaf');
  addEdge(graph, 'e-3', 'dep', 'owner');
  return graph;
}

describe('mapQueryOutcomeToHighlight', () => {
  it('maps a found path to an explicit node/edge set without depth grading', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'path Owner -> Leaf'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('path');
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['leaf', 'middle', 'owner']);
    expect([...mapping.highlight.edgeIds].sort()).toEqual(['e-1', 'e-2']);
    expect(mapping.highlight.depths).toBeUndefined();
  });

  it('maps a missing path to a notice, not a highlight', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'path Owner -> Solo'));
    expect(mapping.status).toBe('notice');
    if (mapping.status !== 'notice') return;
    expect(mapping.message).toBe('No path within 8 hops.');
  });

  it('maps affected to a depth-graded highlight (0 = seed)', () => {
    const graph = seedGraph();
    addNode(graph, 'transitive', 'Transitive');
    addEdge(graph, 'e-4', 'transitive', 'dep');
    const mapping = mapQueryOutcomeToHighlight(runQuery(graph, 'affected Owner 2'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('affected');
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['dep', 'owner', 'transitive']);
    expect([...mapping.highlight.edgeIds].sort()).toEqual(['e-3', 'e-4']);
    expect(mapping.highlight.depths?.get('owner')).toBe(0);
    expect(mapping.highlight.depths?.get('dep')).toBe(1);
    expect(mapping.highlight.depths?.get('transitive')).toBe(2);
  });

  it('maps an affected seed without dependents to a minimal seed-only highlight', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'affected Solo'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect([...mapping.highlight.nodeIds]).toEqual(['solo']);
    expect([...mapping.highlight.edgeIds]).toEqual([]);
    expect(mapping.highlight.depths?.get('solo')).toBe(0);
  });

  it('maps neighbors to the exact neighborhood sets with depth grading (0 = seed)', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'neighbors Middle 1'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.highlight.kind).toBe('neighbors');
    expect([...mapping.highlight.nodeIds].sort()).toEqual(['leaf', 'middle', 'owner']);
    expect([...mapping.highlight.edgeIds].sort()).toEqual(['e-1', 'e-2']);
    expect(mapping.highlight.depths?.get('middle')).toBe(0);
    expect(mapping.highlight.depths?.get('owner')).toBe(1);
    expect(mapping.highlight.depths?.get('leaf')).toBe(1);
  });

  it('maps ambiguous outcomes to a candidate list instead of a highlight', () => {
    const graph = seedGraph();
    addNode(graph, 'owner-two', 'Owner Two', 'repository');
    const mapping = mapQueryOutcomeToHighlight(runQuery(graph, 'neighbors Own'));
    expect(mapping.status).toBe('candidates');
    if (mapping.status !== 'candidates') return;
    expect(mapping.operand).toBe('target');
    expect(mapping.candidates.map((candidate) => candidate.id)).toEqual(['owner', 'owner-two']);
  });

  it('maps syntax and not-found outcomes to error hints', () => {
    const syntax = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'path Owner'));
    expect(syntax.status).toBe('error');
    if (syntax.status === 'error') expect(syntax.message).toContain('path expects');

    const notFound = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'affected Nobody'));
    expect(notFound.status).toBe('error');
    if (notFound.status === 'error') expect(notFound.message).toBe('No entity matches "Nobody".');
  });

  it('returns frozen highlight objects backed by immutable sets', () => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(seedGraph(), 'neighbors Owner 1'));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(Object.isFrozen(mapping.highlight)).toBe(true);
    expect(() => (mapping.highlight.nodeIds as Set<string>).add('nope')).toThrow();
  });
});
