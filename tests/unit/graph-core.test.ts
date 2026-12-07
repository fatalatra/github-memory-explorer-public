import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import {
  createGraph,
  type MemoryEdgeAttributes,
  type MemoryGraph,
  type MemoryNodeAttributes,
} from '../../src/renderer/graph/build-graph';
import { getNeighborhood } from '../../src/renderer/graph/neighborhood';
import { LayoutRegistry } from '../../src/renderer/graph/layout-registry';
import {
  STORED_LAYOUT_TRANSITION_MS,
  createAppearanceReducers,
  resolveNodeAppearanceState,
} from '../../src/renderer/graph/SigmaGraphView';

const snapshot = baseline as SnapshotV2;

function cloneSnapshot(): SnapshotV2 {
  return structuredClone(snapshot);
}

function reverseSnapshotOrder(value: SnapshotV2): SnapshotV2 {
  return {
    ...value,
    entities: [...value.entities].reverse(),
    relationships: [...value.relationships].reverse(),
  };
}

describe('typed Graphology model', () => {
  it('creates all baseline endpoints with entity and relationship attributes', () => {
    const graph = createGraph(snapshot);
    const entity = snapshot.entities[0];
    const relationship = snapshot.relationships[0];

    expect(graph).toBeInstanceOf(Graph);
    expect(graph.order).toBe(79);
    expect(graph.size).toBe(83);
    expect(graph.getNodeAttributes(entity.id)).toMatchObject({
      id: entity.id,
      type: entity.type,
      confidence: entity.confidence,
      sourceRef: entity.sourceRef,
      x: snapshot.layouts.galaxy[entity.id].x,
      y: snapshot.layouts.galaxy[entity.id].y,
    });
    expect(graph.getEdgeAttributes(relationship.id)).toMatchObject({
      id: relationship.id,
      type: relationship.type,
      confidence: relationship.confidence,
      sourceRef: relationship.sourceRef,
    });
    expect(graph.extremities(relationship.id)).toEqual([
      relationship.source,
      relationship.target,
    ]);
  });

  it('rejects duplicate entity IDs, relationship IDs, and missing endpoints', () => {
    const duplicateEntity = cloneSnapshot();
    duplicateEntity.entities.push({ ...duplicateEntity.entities[0] });
    expect(() => createGraph(duplicateEntity)).toThrow(/duplicate entity id/u);

    const duplicateRelationship = cloneSnapshot();
    duplicateRelationship.relationships.push({ ...duplicateRelationship.relationships[0] });
    expect(() => createGraph(duplicateRelationship)).toThrow(/duplicate relationship id/u);

    const missingEndpoint = cloneSnapshot();
    missingEndpoint.relationships[0] = {
      ...missingEndpoint.relationships[0],
      target: 'repository:00000000000000000000',
    };
    expect(() => createGraph(missingEndpoint)).toThrow(/missing endpoint/u);
  });
});

describe('deterministic immutable neighborhoods', () => {
  it('returns exact one-hop owner context and induced relationship IDs', () => {
    const graph = createGraph(snapshot);
    const owner = snapshot.entities.find((entity) => entity.type === 'owner')!;
    const domainIds = snapshot.entities
      .filter((entity) => entity.type === 'domain')
      .map((entity) => entity.id)
      .sort();
    const relationshipIds = snapshot.relationships
      .filter((relationship) => relationship.source === owner.id && domainIds.includes(relationship.target))
      .map((relationship) => relationship.id)
      .sort();
    const neighborhood = getNeighborhood(graph, owner.id, 1);

    expect([...neighborhood.nodeIds]).toEqual([owner.id, ...domainIds].sort());
    expect([...neighborhood.edgeIds]).toEqual(relationshipIds);
    expect(Object.isFrozen(neighborhood)).toBe(true);
    expect(Object.isFrozen(neighborhood.nodeIds)).toBe(true);
    expect((neighborhood.nodeIds as Set<string>).add).toBeUndefined();
    expect((neighborhood.edgeIds as Set<string>).delete).toBeUndefined();
    expect(() => Set.prototype.add.call(neighborhood.nodeIds, 'injected')).toThrow(TypeError);
    expect(neighborhood.nodeIds.has('injected')).toBe(false);
  });

  it('expands monotonically through two, three, and all hops', () => {
    const graph = createGraph(snapshot);
    const ownerId = snapshot.entities.find((entity) => entity.type === 'owner')!.id;
    const one = getNeighborhood(graph, ownerId, 1);
    const two = getNeighborhood(graph, ownerId, 2);
    const three = getNeighborhood(graph, ownerId, 3);
    const all = getNeighborhood(graph, ownerId, 'all');

    expect(two.nodeIds.size).toBeGreaterThan(one.nodeIds.size);
    expect(three.nodeIds.size).toBeGreaterThan(two.nodeIds.size);
    expect(all.nodeIds.size).toBe(graph.order);
    expect(all.edgeIds.size).toBe(graph.size);
    expect([...one.nodeIds].every((id) => two.nodeIds.has(id))).toBe(true);
    expect([...two.nodeIds].every((id) => three.nodeIds.has(id))).toBe(true);
    expect([...three.nodeIds].every((id) => all.nodeIds.has(id))).toBe(true);
  });

  it('is stable across graph insertion order and rejects unknown centers', () => {
    const ownerId = snapshot.entities.find((entity) => entity.type === 'owner')!.id;
    const forward = getNeighborhood(createGraph(snapshot), ownerId, 3);
    const reverse = getNeighborhood(createGraph(reverseSnapshotOrder(snapshot)), ownerId, 3);

    expect([...reverse.nodeIds]).toEqual([...forward.nodeIds]);
    expect([...reverse.edgeIds]).toEqual([...forward.edgeIds]);
    expect(() => getNeighborhood(createGraph(snapshot), 'repository:missing', 1)).toThrow(/unknown node/u);
  });
});

describe('named stored layout registry', () => {
  it('copies and freezes complete finite coordinate maps without filter recomputation', () => {
    const layouts = structuredClone(snapshot.layouts);
    const registry = new LayoutRegistry(layouts);
    const repositoryId = snapshot.entities.find((entity) => entity.type === 'repository')!.id;
    const before = registry.get('galaxy', repositoryId);
    const mapBefore = registry.getLayout('galaxy');

    layouts.galaxy[repositoryId].x += 10_000;
    registry.setVisible(new Set([repositoryId]));

    expect(registry.names).toEqual(['galaxy', 'blueprint', 'chronicle']);
    expect(registry.get('galaxy', repositoryId)).toEqual(before);
    expect(registry.getLayout('galaxy')).toBe(mapBefore);
    expect([...registry.getVisible()]).toEqual([repositoryId]);
    expect(Object.isFrozen(mapBefore)).toBe(true);
    expect(Object.isFrozen(before)).toBe(true);
    for (const name of registry.names) {
      expect(Object.keys(registry.getLayout(name))).toHaveLength(snapshot.entities.length);
      for (const point of Object.values(registry.getLayout(name))) {
        expect(Number.isFinite(point.x)).toBe(true);
        expect(Number.isFinite(point.y)).toBe(true);
        expect(Object.isFrozen(point)).toBe(true);
      }
    }
  });

  it('rejects incomplete, non-finite, and unknown visible IDs', () => {
    const incomplete = structuredClone(snapshot.layouts);
    delete incomplete.blueprint[snapshot.entities[0].id];
    expect(() => new LayoutRegistry(incomplete)).toThrow(/exactly the same entity ids/u);

    const nonFinite = structuredClone(snapshot.layouts);
    nonFinite.chronicle[snapshot.entities[0].id].x = Number.POSITIVE_INFINITY;
    expect(() => new LayoutRegistry(nonFinite)).toThrow(/finite point/u);

    const extra = {
      ...structuredClone(snapshot.layouts),
      surprise: structuredClone(snapshot.layouts.galaxy),
    } as SnapshotV2['layouts'];
    expect(() => new LayoutRegistry(extra)).toThrow(/exactly galaxy, blueprint, and chronicle/u);

    const registry = new LayoutRegistry(snapshot.layouts);
    expect(() => registry.setVisible(new Set(['repository:missing']))).toThrow(/unknown entity id/u);
  });
});

describe('shared appearance reducers', () => {
  function makeAppearanceGraph(): MemoryGraph {
    const graph = new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
      type: 'undirected',
      multi: true,
      allowSelfLoops: false,
    });
    for (const id of ['selected', 'neighbor', 'remote']) {
      graph.addNode(id, {
        id,
        type: 'repository',
        label: id,
        confidence: 'confirmed',
        sourceRef: 'source:00000000000000000000',
        x: 0,
        y: 0,
        size: 8,
        color: '#6cb6ff',
      });
    }
    graph.addEdgeWithKey('edge', 'selected', 'neighbor', {
      id: 'edge',
      source: 'selected',
      target: 'neighbor',
      type: 'related',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000000',
      size: 1,
      color: '#343a45',
    });
    return graph;
  }

  it('classifies neutral, dim, neighbor, and selected nodes', () => {
    const graph = makeAppearanceGraph();
    const visibleNodeIds = new Set(graph.nodes());

    expect(resolveNodeAppearanceState(graph, 'remote', {})).toBe('neutral');
    expect(resolveNodeAppearanceState(graph, 'selected', { selectedEntityId: 'selected' })).toBe('selected');
    expect(resolveNodeAppearanceState(graph, 'neighbor', { selectedEntityId: 'selected' })).toBe('neighbor');
    expect(resolveNodeAppearanceState(graph, 'remote', { selectedEntityId: 'selected' })).toBe('dim');

    const reducers = createAppearanceReducers(graph, visibleNodeIds, {
      selectedEntityId: 'selected',
    });
    expect(reducers.nodeReducer('selected', graph.getNodeAttributes('selected'))).toMatchObject({
      color: '#6cb6ff',
      forceLabel: true,
      highlighted: true,
      hidden: false,
    });
    expect(reducers.nodeReducer('neighbor', graph.getNodeAttributes('neighbor')).hidden).toBe(false);
    expect(reducers.nodeReducer('remote', graph.getNodeAttributes('remote')).label).toBeNull();
    expect(reducers.edgeReducer('edge', graph.getEdgeAttributes('edge')).hidden).toBe(false);
  });

  it('hides filtered nodes and incident edges and uses a bounded stored-layout duration', () => {
    const graph = makeAppearanceGraph();
    const reducers = createAppearanceReducers(graph, new Set(['selected']), {});

    expect(reducers.nodeReducer('neighbor', graph.getNodeAttributes('neighbor')).hidden).toBe(true);
    expect(reducers.edgeReducer('edge', graph.getEdgeAttributes('edge')).hidden).toBe(true);
    expect(STORED_LAYOUT_TRANSITION_MS).toBeGreaterThanOrEqual(220);
    expect(STORED_LAYOUT_TRANSITION_MS).toBeLessThanOrEqual(320);
  });

  it('hides an induced edge unless the render set explicitly permits it', () => {
    const graph = makeAppearanceGraph();
    graph.addEdgeWithKey('induced-edge', 'neighbor', 'remote', {
      id: 'induced-edge',
      source: 'neighbor',
      target: 'remote',
      type: 'related',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000000',
      size: 1,
      color: '#343a45',
    });
    const reducers = createAppearanceReducers(
      graph,
      new Set(graph.nodes()),
      {},
      undefined,
      undefined,
      new Set(['edge']),
    );

    expect(reducers.edgeReducer('edge', graph.getEdgeAttributes('edge')).hidden).toBe(false);
    expect(reducers.edgeReducer('induced-edge', graph.getEdgeAttributes('induced-edge')).hidden).toBe(true);
  });

  it('preserves finite positions in every Sigma node-reducer result', () => {
    const graph = makeAppearanceGraph();
    const reducers = createAppearanceReducers(graph, new Set(['selected', 'neighbor']), {
      selectedEntityId: 'selected',
    });

    for (const nodeId of graph.nodes()) {
      const reduced = reducers.nodeReducer(nodeId, graph.getNodeAttributes(nodeId));
      expect(Number.isFinite(reduced.x), `${nodeId} x`).toBe(true);
      expect(Number.isFinite(reduced.y), `${nodeId} y`).toBe(true);
    }
  });
});
