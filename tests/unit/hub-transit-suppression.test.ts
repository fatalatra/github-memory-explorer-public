import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { Entity, EntityType, Point, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { createGraph, type MemoryGraph } from '../../src/renderer/graph/create-graph';
import {
  HUB_TRANSIT_DEGREE_FLOOR,
  getNeighborhood,
  resolveHubDegreeThreshold,
} from '../../src/renderer/graph/neighborhood';
import { materializeOrbit, relationshipDepths } from '../../src/renderer/modes/orbit-materialization';

const baselineSnapshot = baseline as SnapshotV2;

const CENTER_ID = 'repository:center';
const HUB_ID = 'repository:hub';
const CHAIN_MID_ID = 'module:mid';
const CHAIN_END_ID = 'file:end';

const hubLeafId = (index: number): string => `artifact:hub-${String(index).padStart(3, '0')}`;
const pathNodeId = (index: number): string => `module:path-${String(index).padStart(3, '0')}`;

function entityOf(id: string): Entity {
  return {
    id,
    type: id.slice(0, id.indexOf(':')) as EntityType,
    label: id,
    confidence: 'confirmed',
    sourceRef: 'source:hub-transit-test',
  };
}

function relationshipOf(id: string, source: string, target: string): Relationship {
  return {
    id,
    source,
    target,
    type: 'related',
    confidence: 'confirmed',
    sourceRef: 'source:hub-transit-test',
  };
}

function snapshotOf(entityIds: readonly string[], relationships: readonly Relationship[]): SnapshotV2 {
  const pointOf = (id: string): Point => {
    let hash = 7;
    for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
    return { x: hash / 9973, y: (hash % 389) / 389 };
  };
  const coordinates = Object.fromEntries(entityIds.map((id) => [id, pointOf(id)]));
  return {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt: '2026-07-18T00:00:00.000Z',
    sanitizerVersion: 'hub-transit-test',
    entities: entityIds.map(entityOf),
    relationships: [...relationships],
    layouts: {
      galaxy: structuredClone(coordinates),
      blueprint: structuredClone(coordinates),
      chronicle: structuredClone(coordinates),
    },
    coverage: {},
  };
}

/**
 * 64 nodes: center -- hub (degree 61: center + 60 leaves), center -- mid -- end.
 * p99 index int(64 * 0.99) = 63 -> threshold = max(50, 61) = 61; hub is suppressed.
 */
function buildHubSnapshot(leafCount = 60): SnapshotV2 {
  const leafIds = Array.from({ length: leafCount }, (_, index) => hubLeafId(index));
  return snapshotOf(
    [CENTER_ID, HUB_ID, CHAIN_MID_ID, CHAIN_END_ID, ...leafIds],
    [
      relationshipOf('rel:center-hub', CENTER_ID, HUB_ID),
      relationshipOf('rel:center-mid', CENTER_ID, CHAIN_MID_ID),
      relationshipOf('rel:mid-end', CHAIN_MID_ID, CHAIN_END_ID),
      ...leafIds.map((leafId) => relationshipOf(`rel:hub-${leafId}`, HUB_ID, leafId)),
    ],
  );
}

/**
 * Flooding scenario: a 200-leaf super-hub competes with a legitimate deep path
 * (center -> path-000 -> ... -> path-149). Focus budget is 120 nodes, so without
 * suppression the hub leaves (depth 2) outrank and evict the deep path nodes.
 */
function buildFloodingSnapshot(): SnapshotV2 {
  const leafIds = Array.from({ length: 200 }, (_, index) => hubLeafId(index));
  const pathIds = Array.from({ length: 150 }, (_, index) => pathNodeId(index));
  return snapshotOf(
    [CENTER_ID, HUB_ID, ...leafIds, ...pathIds],
    [
      relationshipOf('rel:center-hub', CENTER_ID, HUB_ID),
      relationshipOf('rel:center-path', CENTER_ID, pathNodeId(0)),
      ...leafIds.map((leafId) => relationshipOf(`rel:hub-${leafId}`, HUB_ID, leafId)),
      ...pathIds.slice(1).map((id, index) => relationshipOf(`rel:path-${index}`, pathIds[index]!, id)),
    ],
  );
}

describe('hub-transit suppression · degree threshold', () => {
  it('derives the p99 degree threshold with the Graphify floor of 50', () => {
    expect(HUB_TRANSIT_DEGREE_FLOOR).toBe(50);
    expect(resolveHubDegreeThreshold(createGraph(buildHubSnapshot()))).toBe(61);
    // Baseline peaks at degree 16, so the floor wins and nothing qualifies as a hub.
    expect(resolveHubDegreeThreshold(createGraph(baselineSnapshot))).toBe(50);
  });
});

describe('hub-transit suppression · threshold memoization', () => {
  const countingComputer = (calls: { value: number }) => (graph: MemoryGraph): number => {
    calls.value += 1;
    const degrees = graph.nodes().map((nodeId) => graph.degree(nodeId)).sort((a, b) => a - b);
    return Math.max(HUB_TRANSIT_DEGREE_FLOOR, degrees[Math.floor(degrees.length * 0.99)]!);
  };

  it('computes the p99 threshold once per graph instance', () => {
    const graph = createGraph(buildHubSnapshot());
    const calls = { value: 0 };
    const compute = vi.fn(countingComputer(calls));

    expect(resolveHubDegreeThreshold(graph, compute)).toBe(61);
    expect(resolveHubDegreeThreshold(graph, compute)).toBe(61);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(calls.value).toBe(1);
  });

  it('recomputes the threshold for a new graph object (cache keyed by reference)', () => {
    const compute = vi.fn(countingComputer({ value: 0 }));
    const first = createGraph(buildHubSnapshot());
    const second = createGraph(buildHubSnapshot());

    resolveHubDegreeThreshold(first, compute);
    resolveHubDegreeThreshold(second, compute);

    expect(compute).toHaveBeenCalledTimes(2);
    expect(resolveHubDegreeThreshold(first, compute)).toBe(61);
    expect(compute).toHaveBeenCalledTimes(2);
  });
});

describe('hub-transit suppression · getNeighborhood', () => {
  const snapshot = buildHubSnapshot();

  it('keeps the super-hub as a leaf but never floods the neighborhood through it', () => {
    const graph = createGraph(snapshot);
    const neighborhood = getNeighborhood(graph, CENTER_ID, 'all');

    expect(neighborhood.nodeIds.has(HUB_ID)).toBe(true);
    expect(neighborhood.nodeIds.has(CHAIN_END_ID)).toBe(true);
    expect(neighborhood.nodeIds.has(hubLeafId(0))).toBe(false);
    expect([...neighborhood.nodeIds].filter((id) => id.startsWith('artifact:hub-'))).toEqual([]);
    expect(neighborhood.nodeIds.size).toBe(4);
    expect(neighborhood.edgeIds.has('rel:center-hub')).toBe(true);
    expect(neighborhood.edgeIds.has(`rel:hub-${hubLeafId(0)}`)).toBe(false);
  });

  it('matches the legacy traversal when suppression is disabled', () => {
    const graph = createGraph(snapshot);
    const suppressed = getNeighborhood(graph, CENTER_ID, 'all');
    const legacy = getNeighborhood(graph, CENTER_ID, 'all', { suppressHubTransit: false });

    expect(legacy.nodeIds.size).toBe(graph.order);
    expect(legacy.nodeIds.has(hubLeafId(0))).toBe(true);
    expect([...suppressed.nodeIds].every((id) => legacy.nodeIds.has(id))).toBe(true);
  });

  it('honors an explicit degree threshold override', () => {
    const graph = createGraph(snapshot);
    const strict = getNeighborhood(graph, CENTER_ID, 'all', { hubDegreeThreshold: 2 });
    expect(strict.nodeIds.has(CHAIN_MID_ID)).toBe(true);
    expect(strict.nodeIds.has(CHAIN_END_ID)).toBe(false);

    const relaxed = getNeighborhood(graph, CENTER_ID, 'all', { hubDegreeThreshold: 3 });
    expect(relaxed.nodeIds.has(CHAIN_END_ID)).toBe(true);
    expect(relaxed.nodeIds.has(hubLeafId(0))).toBe(false);
  });

  it('still expands the super-hub itself when it is the focus center', () => {
    const graph = createGraph(snapshot);
    const neighborhood = getNeighborhood(graph, HUB_ID, 1);

    expect(neighborhood.nodeIds.size).toBe(62);
    expect(neighborhood.nodeIds.has(hubLeafId(0))).toBe(true);
    expect(neighborhood.nodeIds.has(CENTER_ID)).toBe(true);
  });

  it('rejects non-finite, negative, and zero thresholds', () => {
    const graph = createGraph(snapshot);
    expect(() => getNeighborhood(graph, CENTER_ID, 1, { hubDegreeThreshold: Number.NaN })).toThrow(TypeError);
    expect(() => getNeighborhood(graph, CENTER_ID, 1, { hubDegreeThreshold: -1 })).toThrow(TypeError);
    expect(() => getNeighborhood(graph, CENTER_ID, 1, { hubDegreeThreshold: 0 })).toThrow(TypeError);
  });

  it('leaves hub-free graphs untouched (baseline parity)', () => {
    const graph = createGraph(baselineSnapshot);
    const ownerId = baselineSnapshot.entities.find((entity) => entity.type === 'owner')!.id;
    const defaults = getNeighborhood(graph, ownerId, 'all');
    const disabled = getNeighborhood(graph, ownerId, 'all', { suppressHubTransit: false });

    expect([...defaults.nodeIds]).toEqual([...disabled.nodeIds]);
    expect([...defaults.edgeIds]).toEqual([...disabled.edgeIds]);
    expect(defaults.nodeIds.size).toBe(graph.order);
  });
});

describe('hub-transit suppression · relationshipDepths', () => {
  const snapshot = buildHubSnapshot();

  it('marks the super-hub at depth 1 but never assigns depths through it', () => {
    const depths = relationshipDepths(snapshot, CENTER_ID, 'all');

    expect(depths[CENTER_ID]).toBe(0);
    expect(depths[HUB_ID]).toBe(1);
    expect(depths[CHAIN_MID_ID]).toBe(1);
    expect(depths[CHAIN_END_ID]).toBe(2);
    expect(depths[hubLeafId(0)]).toBeUndefined();
  });

  it('assigns depths through the hub when suppression is disabled', () => {
    const depths = relationshipDepths(snapshot, CENTER_ID, 'all', { suppressHubTransit: false });

    expect(depths[hubLeafId(0)]).toBe(2);
  });

  it('expands a super-hub seed itself', () => {
    const depths = relationshipDepths(snapshot, HUB_ID, 1);

    expect(depths[hubLeafId(0)]).toBe(1);
    expect(depths[CENTER_ID]).toBe(1);
  });
});

describe('hub-transit suppression · materializeOrbit integration', () => {
  it('keeps the legitimate deep path in the focus render set instead of hub leaves', () => {
    const snapshot = buildFloodingSnapshot();
    const layout = Object.freeze({ ...snapshot.layouts.galaxy });
    const state = createInitialExplorerState({ selectedEntityId: CENTER_ID, focusDepth: 'all' });

    const suppressed = materializeOrbit(snapshot, state, 'focus', layout);
    expect(suppressed.nodeIds).toContain(HUB_ID);
    expect(suppressed.nodeIds).toContain(pathNodeId(40));
    expect(suppressed.nodeIds).not.toContain(hubLeafId(0));

    const flooded = materializeOrbit(snapshot, state, 'focus', layout, { suppressHubTransit: false });
    expect(flooded.nodeIds).toContain(hubLeafId(0));
    expect(flooded.nodeIds).not.toContain(pathNodeId(40));
  });
});
