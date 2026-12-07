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
  setAmbientCommunityColors,
  setAmbientQueryHighlight,
} from '../../src/renderer/graph/appearance-reducers';
import { communityColor } from '../../src/renderer/graph/community-colors';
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

/** a, b -> community c0; c -> community c1; d unmapped. */
function tintMap(): ReadonlyMap<string, string> {
  return new Map([
    ['a', communityColor('c0')],
    ['b', communityColor('c0')],
    ['c', communityColor('c1')],
  ]);
}

function affectedHighlight(): QueryHighlight {
  return Object.freeze({
    kind: 'affected',
    nodeIds: new Set(['a', 'b']),
    edgeIds: new Set(['e-1']),
    depths: new Map([['a', 0], ['b', 1]]),
  });
}

afterEach(() => {
  setAmbientCommunityColors(null);
  setAmbientQueryHighlight(null);
});

describe('community node tint', () => {
  it('tints neutral nodes by their community color only', () => {
    const graph = seedGraph();
    const tints = tintMap();
    const reducers = createAppearanceReducers(
      graph, VISIBLE, {}, undefined, undefined, undefined, undefined, tints,
    );
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).color).toBe(communityColor('c0'));
    expect(reducers.nodeReducer('b', graph.getNodeAttributes('b')).color).toBe(communityColor('c0'));
    expect(reducers.nodeReducer('c', graph.getNodeAttributes('c')).color).toBe(communityColor('c1'));
    // Unmapped nodes keep their legacy attribute color.
    expect(reducers.nodeReducer('d', graph.getNodeAttributes('d')).color).toBe('#ffffff');
    // Neutral sizing/labels stay untouched by the tint.
    expect(reducers.nodeReducer('a', graph.getNodeAttributes('a')).size).toBeCloseTo(1, 5);
  });

  it('falls back to the ambient map and lets an explicit null override it', () => {
    const graph = seedGraph();
    setAmbientCommunityColors(tintMap());
    const ambient = createAppearanceReducers(graph, VISIBLE, {});
    expect(ambient.nodeReducer('a', graph.getNodeAttributes('a')).color).toBe(communityColor('c0'));

    const explicitNull = createAppearanceReducers(
      graph, VISIBLE, {}, undefined, undefined, undefined, undefined, null,
    );
    expect(explicitNull.nodeReducer('a', graph.getNodeAttributes('a')).color).toBe('#ffffff');
  });
});

describe('state priority over the community tint', () => {
  it('query highlight wins over the community tint', () => {
    const graph = seedGraph();
    const reducers = createAppearanceReducers(
      graph, VISIBLE, {}, undefined, undefined, undefined, affectedHighlight(), tintMap(),
    );
    const accent = reducers.nodeReducer('a', graph.getNodeAttributes('a'));
    expect(accent.color).toBe('#ffffff');
    expect(accent.size).toBeCloseTo(1.45, 5);
    // Nodes dimmed by the query stay dim, never community-tinted.
    const dimmed = reducers.nodeReducer('c', graph.getNodeAttributes('c'));
    expect(dimmed.color).toBe('rgba(255, 255, 255, 0.28)');
  });

  it('selection and hover neighborhoods win over the community tint', () => {
    const graph = seedGraph();
    const tints = tintMap();
    const selected = createAppearanceReducers(
      graph, VISIBLE, { selectedEntityId: 'a' }, undefined, undefined, undefined, undefined, tints,
    );
    const accent = selected.nodeReducer('a', graph.getNodeAttributes('a'));
    expect(accent.color).toBe('#ffffff');
    expect(accent.highlighted).toBe(true);
    expect(accent.size).toBeCloseTo(1.55, 5);
    const neighbor = selected.nodeReducer('b', graph.getNodeAttributes('b'));
    expect(neighbor.color).toBe('#ffffff');
    expect(neighbor.size).toBeCloseTo(1.12, 5);
    const dimmed = selected.nodeReducer('c', graph.getNodeAttributes('c'));
    expect(dimmed.color).toBe('rgba(255, 255, 255, 0.28)');
  });

  it('never tints edges', () => {
    const graph = seedGraph();
    const legacy = createAppearanceReducers(graph, VISIBLE, {});
    const tinted = createAppearanceReducers(
      graph, VISIBLE, {}, undefined, undefined, undefined, undefined, tintMap(),
    );
    for (const edgeId of ['e-1', 'e-2']) {
      expect(tinted.edgeReducer(edgeId, graph.getEdgeAttributes(edgeId)))
        .toStrictEqual(legacy.edgeReducer(edgeId, graph.getEdgeAttributes(edgeId)));
    }
  });
});

describe('legacy appearance lock (community mode off)', () => {
  it('is byte-identical with an explicit null map', () => {
    const graph = seedGraph();
    const legacy = createAppearanceReducers(graph, VISIBLE, {});
    const off = createAppearanceReducers(
      graph, VISIBLE, {}, undefined, undefined, undefined, undefined, null,
    );
    for (const nodeId of VISIBLE) {
      expect(off.nodeReducer(nodeId, graph.getNodeAttributes(nodeId)))
        .toStrictEqual(legacy.nodeReducer(nodeId, graph.getNodeAttributes(nodeId)));
    }
    for (const edgeId of ['e-1', 'e-2']) {
      expect(off.edgeReducer(edgeId, graph.getEdgeAttributes(edgeId)))
        .toStrictEqual(legacy.edgeReducer(edgeId, graph.getEdgeAttributes(edgeId)));
    }
  });

  it('is byte-identical for every interaction state when the map is null', () => {
    const graph = seedGraph();
    for (const interaction of [{}, { selectedEntityId: 'a' }, { hoveredEntityId: 'b' }]) {
      const legacy = createAppearanceReducers(graph, VISIBLE, interaction);
      const off = createAppearanceReducers(
        graph, VISIBLE, interaction, undefined, undefined, undefined, undefined, null,
      );
      for (const nodeId of VISIBLE) {
        expect(off.nodeReducer(nodeId, graph.getNodeAttributes(nodeId)))
          .toStrictEqual(legacy.nodeReducer(nodeId, graph.getNodeAttributes(nodeId)));
      }
    }
  });
});
