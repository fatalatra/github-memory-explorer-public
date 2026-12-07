import Graph from 'graphology';
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import {
  createAppearanceReducers,
  resolveNodeAppearanceState,
  setAmbientQueryHighlight,
} from '../../src/renderer/graph/appearance-reducers';
import type { QueryHighlight } from '../../src/renderer/graph/query-highlight';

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

/** a --e-1--> b --e-2--> c, plus isolated d. */
function seedGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'a', 'A');
  addNode(graph, 'b', 'B');
  addNode(graph, 'c', 'C');
  addNode(graph, 'd', 'D');
  addEdge(graph, 'e-1', 'a', 'b');
  addEdge(graph, 'e-2', 'b', 'c');
  return graph;
}

const VISIBLE = new Set(['a', 'b', 'c', 'd']);

function affectedHighlight(): QueryHighlight {
  return Object.freeze({
    kind: 'affected',
    nodeIds: new Set(['a', 'b']),
    edgeIds: new Set(['e-1']),
    depths: new Map([['a', 0], ['b', 1]]),
  });
}

afterEach(() => {
  setAmbientQueryHighlight(null);
});

describe('resolveNodeAppearanceState with a query highlight', () => {
  it('accents depth-0 nodes and grades deeper nodes', () => {
    const graph = seedGraph();
    const highlight = affectedHighlight();
    expect(resolveNodeAppearanceState(graph, 'a', {}, highlight)).toBe('query');
    expect(resolveNodeAppearanceState(graph, 'b', {}, highlight)).toBe('query-deep');
    expect(resolveNodeAppearanceState(graph, 'c', {}, highlight)).toBe('dim');
    expect(resolveNodeAppearanceState(graph, 'd', {}, highlight)).toBe('dim');
  });

  it('treats every node as primary accent when no depths are provided', () => {
    const graph = seedGraph();
    const highlight: QueryHighlight = Object.freeze({
      kind: 'path',
      nodeIds: new Set(['a', 'b', 'c']),
      edgeIds: new Set(['e-1', 'e-2']),
    });
    expect(resolveNodeAppearanceState(graph, 'a', {}, highlight)).toBe('query');
    expect(resolveNodeAppearanceState(graph, 'c', {}, highlight)).toBe('query');
    expect(resolveNodeAppearanceState(graph, 'd', {}, highlight)).toBe('dim');
  });

  it('lets the highlight win over an active selection outside the result set', () => {
    const graph = seedGraph();
    const highlight = affectedHighlight();
    expect(resolveNodeAppearanceState(graph, 'c', { selectedEntityId: 'c' }, highlight)).toBe('dim');
    expect(resolveNodeAppearanceState(graph, 'a', { selectedEntityId: 'c' }, highlight)).toBe('query');
  });
});

describe('createAppearanceReducers with a query highlight', () => {
  it('renders the accent without glow, graded deep nodes, and dimmed context', () => {
    const graph = seedGraph();
    const reducers = createAppearanceReducers(graph, VISIBLE, {}, undefined, undefined, undefined, affectedHighlight());

    const accent = reducers.nodeReducer('a', graph.getNodeAttributes('a'));
    expect(accent.hidden).toBe(false);
    expect(accent.color).toBe('#ffffff');
    expect(accent.highlighted).toBe(false);
    expect(accent.forceLabel).toBe(true);
    expect(accent.label).toBe('A');
    expect(accent.size).toBeCloseTo(1.45, 5);
    expect(accent.zIndex).toBe(3);

    const deep = reducers.nodeReducer('b', graph.getNodeAttributes('b'));
    expect(deep.color).toBe('#ffffff');
    expect(deep.highlighted).toBe(false);
    expect(deep.size).toBeCloseTo(1.12, 5);
    expect(deep.zIndex).toBe(2);

    const dimmed = reducers.nodeReducer('c', graph.getNodeAttributes('c'));
    expect(dimmed.color).toBe('rgba(255, 255, 255, 0.28)');
    expect(dimmed.size).toBeCloseTo(0.82, 5);
    expect(dimmed.label).toBeNull();
  });

  it('accents exactly the explicit edge set and dims the rest', () => {
    const graph = seedGraph();
    const reducers = createAppearanceReducers(graph, VISIBLE, {}, undefined, undefined, undefined, affectedHighlight());

    const accent = reducers.edgeReducer('e-1', graph.getEdgeAttributes('e-1'));
    expect(accent.hidden).toBe(false);
    expect(accent.zIndex).toBe(3);
    expect(accent.size).toBeCloseTo(2.1, 5);
    expect(accent.color).toBe('rgba(255, 255, 255, 0.82)');

    const dimmed = reducers.edgeReducer('e-2', graph.getEdgeAttributes('e-2'));
    expect(dimmed.hidden).toBe(false);
    expect(dimmed.zIndex).toBe(0);
    expect(dimmed.color).toBe('rgba(57, 64, 75, 0.1)');
  });

  it('keeps highlight ids outside the visibility set hidden (hit-set ≡ render-set)', () => {
    const graph = seedGraph();
    const visible = new Set(['a', 'b', 'c']);
    const highlight: QueryHighlight = Object.freeze({
      kind: 'neighbors',
      nodeIds: new Set(['d']),
      edgeIds: new Set(),
    });
    const reducers = createAppearanceReducers(graph, visible, {}, undefined, undefined, undefined, highlight);
    expect(reducers.nodeReducer('d', graph.getNodeAttributes('d')).hidden).toBe(true);
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).color).toBe('rgba(255, 255, 255, 0.28)');
  });

  it('falls back to the ambient highlight when no explicit one is passed', () => {
    const graph = seedGraph();
    setAmbientQueryHighlight(affectedHighlight());
    const reducers = createAppearanceReducers(graph, VISIBLE, {});
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).size).toBeCloseTo(1.45, 5);
    expect(reducers.nodeReducer('c', graph.getNodeAttributes('c')).color).toBe('rgba(255, 255, 255, 0.28)');
  });

  it('lets an explicit null override the ambient highlight', () => {
    const graph = seedGraph();
    setAmbientQueryHighlight(affectedHighlight());
    const reducers = createAppearanceReducers(graph, VISIBLE, {}, undefined, undefined, undefined, null);
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).color).toBe('#ffffff');
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).size).toBeCloseTo(1, 5);
    expect(reducers.nodeReducer('c', graph.getNodeAttributes('c')).color).toBe('#ffffff');
  });

  it('clears the ambient highlight when reset', () => {
    const graph = seedGraph();
    setAmbientQueryHighlight(affectedHighlight());
    setAmbientQueryHighlight(null);
    const reducers = createAppearanceReducers(graph, VISIBLE, {});
    expect(reducers.nodeReducer('c', graph.getNodeAttributes('c')).color).toBe('#ffffff');
  });
});
