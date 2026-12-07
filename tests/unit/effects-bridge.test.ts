import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createGraph, type MemoryGraph } from '../../src/renderer/graph/create-graph';
import {
  EMPTY_EFFECTS_TEMPORAL_STATE,
  createEffectsBridge,
  type EffectScene,
  type EffectsRendererPort,
  type EffectsViewInput,
} from '../../src/renderer/effects';

const snapshot = baseline as SnapshotV2;

const CROSSFADE_SCENE_CONTRACT_FIXTURE = {
  fields: Object.freeze([]),
  streams: Object.freeze([]),
  bursts: Object.freeze([]),
  outgoingOpacity: 0.5,
  incomingOpacity: 0.5,
  ambientSpriteCount: 0,
  ambientSpeed: 0,
  parallaxPixels: 0,
  sweep: Object.freeze({ axis: 'x' as const, position: 0, strength: 0 }),
  continuous: false,
  activeUntil: 0,
} satisfies EffectScene;

class FakeEffectsRenderer implements EffectsRendererPort {
  width = 1200;
  height = 800;
  pixelRatio = 1.5;
  offsetX = 0;
  offsetY = 0;
  scale = 2;
  readonly projected: string[] = [];

  getDimensions(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  getRenderParams(): { pixelRatio: number } {
    return { pixelRatio: this.pixelRatio };
  }

  graphToViewport(point: { x: number; y: number }): { x: number; y: number } {
    this.projected.push(`${point.x}:${point.y}`);
    return { x: point.x + this.offsetX, y: point.y + this.offsetY };
  }

  scaleSize(size: number): number {
    return size * this.scale;
  }
}

function makeInitial(graph: MemoryGraph, overrides: Partial<EffectsViewInput> = {}): EffectsViewInput {
  return {
    snapshotGeneration: 1,
    mode: 'galaxy',
    visibleNodeIds: new Set(graph.nodes()),
    prioritizedEdgeIds: [],
    reducedMotion: false,
    ...overrides,
  };
}

function makeHarness(overrides: Partial<EffectsViewInput> = {}) {
  const graph = createGraph(snapshot);
  const renderer = new FakeEffectsRenderer();
  let nowValue = 100;
  const now = vi.fn(() => nowValue);
  const bridge = createEffectsBridge(graph, renderer, makeInitial(graph, overrides), { now });
  return {
    graph,
    renderer,
    bridge,
    now,
    setNow(value: number) { nowValue = value; },
  };
}

function repositoryId(graph: MemoryGraph): string {
  return graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'repository')!;
}

function activityEdgeId(graph: MemoryGraph): string {
  return graph.edges().find((id) => graph.getEdgeAttribute(id, 'type') === 'activityOf')!;
}

describe('generation-safe effects bridge', () => {
  it('exports one deeply frozen default temporal state', () => {
    expect(EMPTY_EFFECTS_TEMPORAL_STATE).toEqual({
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [],
      futureEntityIds: [],
    });
    expect(Object.isFrozen(EMPTY_EFFECTS_TEMPORAL_STATE)).toBe(true);
    expect(Object.isFrozen(EMPTY_EFFECTS_TEMPORAL_STATE.activeEntityIds)).toBe(true);
    expect(Object.isFrozen(EMPTY_EFFECTS_TEMPORAL_STATE.futureEntityIds)).toBe(true);
  });

  it('canonicalizes visibility as membership and prioritized edges as an ordered path', () => {
    const { graph, bridge } = makeHarness();
    const nodes = graph.nodes().slice(0, 3);
    const edges = graph.edges().slice(0, 2);

    const first = bridge.setView(makeInitial(graph, {
      visibleNodeIds: new Set([...nodes, 'unknown-node']),
      prioritizedEdgeIds: [edges[0], 'unknown-edge', edges[1], edges[0]],
    }));
    expect(first.viewGeneration).toBe(1);

    const equal = bridge.setView(makeInitial(graph, {
      visibleNodeIds: new Set([...nodes].reverse()),
      prioritizedEdgeIds: [edges[0], edges[1]],
    }));
    expect(equal.viewGeneration).toBe(1);

    const reordered = bridge.setView(makeInitial(graph, {
      visibleNodeIds: new Set(nodes),
      prioritizedEdgeIds: [edges[1], edges[0]],
    }));
    expect(reordered.viewGeneration).toBe(2);

    const membershipChanged = bridge.setView(makeInitial(graph, {
      visibleNodeIds: new Set(nodes.slice(0, 2)),
      prioritizedEdgeIds: [edges[1], edges[0]],
    }));
    expect(membershipChanged.viewGeneration).toBe(3);
  });

  it('increments view generation at most once per atomic view update and uses input snapshot generation', () => {
    const { graph, bridge, now, setNow } = makeHarness();
    const captured = bridge.captureRevision();
    setNow(250);
    const changed = bridge.setView({
      snapshotGeneration: 7,
      mode: 'blueprint',
      visibleNodeIds: new Set(graph.nodes().slice(0, 4)),
      prioritizedEdgeIds: [graph.edges()[0]],
      reducedMotion: true,
    });

    expect(changed).toEqual({ snapshotGeneration: 7, viewGeneration: 1, interactionRevision: 0 });
    expect(bridge.isCurrent(captured)).toBe(false);
    expect(bridge.createFrame(false).timing.snapshotChangedAt).toBe(250);
    expect(now).toHaveBeenCalledTimes(2);
  });

  it('accepts only canonical visible selection and hover and timestamps one atomic change once', () => {
    const graphForIds = createGraph(snapshot);
    const { graph, bridge, now, setNow } = makeHarness({
      visibleNodeIds: new Set(graphForIds.nodes().slice(0, 4)),
    });
    const [selected, hovered] = graph.nodes().slice(0, 2);
    setNow(300);

    const changed = bridge.setInteraction({ selectedEntityId: selected, hoveredEntityId: hovered });
    expect(changed.interactionRevision).toBe(1);
    expect(now).toHaveBeenCalledTimes(2);
    expect(bridge.createFrame(false).timing).toMatchObject({
      selectedChangedAt: 300,
      hoveredChangedAt: 300,
    });

    bridge.setInteraction({ selectedEntityId: selected, hoveredEntityId: hovered });
    expect(bridge.captureRevision().interactionRevision).toBe(1);
    expect(now).toHaveBeenCalledTimes(2);

    bridge.setInteraction({ selectedEntityId: 'unknown', hoveredEntityId: graph.nodes()[10] });
    expect(bridge.captureRevision().interactionRevision).toBe(2);
    expect(bridge.createFrame(false)).toMatchObject({
      selectedEntityId: undefined,
      hoveredEntityId: undefined,
    });
  });

  it('filters the selected neighborhood back to visible IDs and exposes an immutable readonly set', () => {
    const { graph, bridge } = makeHarness();
    const selected = repositoryId(graph);
    const neighbor = graph.neighbors(selected)[0];
    bridge.setView(makeInitial(graph, { visibleNodeIds: new Set([selected, neighbor]) }));
    bridge.setInteraction({ selectedEntityId: selected });

    const frame = bridge.createFrame(false);
    expect([...frame.neighborIds]).toEqual([neighbor, selected].sort());
    expect(Object.isFrozen(frame.neighborIds)).toBe(true);
    expect((frame.neighborIds as Set<string>).add).toBeUndefined();
  });

  it('content-compares temporal membership and retains membership references for playhead-only updates', () => {
    const { graph, bridge } = makeHarness();
    const [activeA, activeB, future] = graph.nodes().slice(0, 3);
    const first = bridge.setTemporal({
      playhead: '2026-01-01T00:00:00Z',
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [activeB, 'unknown', activeA, activeA],
      futureEntityIds: [future, activeA],
    });
    const temporal = bridge.createFrame(false).temporal;
    expect(temporal.activeEntityIds).toEqual([activeA, activeB].sort());
    expect(temporal.futureEntityIds).toEqual([future]);
    expect(Object.isFrozen(temporal.activeEntityIds)).toBe(true);
    expect(Object.isFrozen(temporal.futureEntityIds)).toBe(true);

    const duplicate = bridge.setTemporal({
      playhead: '2026-01-01T00:00:00Z',
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [activeA, activeB],
      futureEntityIds: [future],
    });
    expect(duplicate.interactionRevision).toBe(first.interactionRevision);

    bridge.setTemporal({
      playhead: '2026-01-02T00:00:00Z',
      isPlaying: true,
      playbackRate: 2,
      activeEntityIds: [activeB, activeA],
      futureEntityIds: [future],
    });
    const updated = bridge.createFrame(false).temporal;
    expect(bridge.captureRevision().interactionRevision).toBe(first.interactionRevision + 1);
    expect(updated.activeEntityIds).toBe(temporal.activeEntityIds);
    expect(updated.futureEntityIds).toBe(temporal.futureEntityIds);
  });

  it('timestamps active entries once per call, removes exits, and refreshes re-entry timestamps', () => {
    const { graph, bridge, now, setNow } = makeHarness();
    const [firstId, secondId, futureId] = graph.nodes().slice(0, 3);
    setNow(400);
    bridge.setTemporal({
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [firstId, secondId],
      futureEntityIds: [futureId],
    });
    expect(bridge.createFrame(false).timing.activeEntityEnteredAt).toEqual({
      [firstId]: 400,
      [secondId]: 400,
    });
    expect(now).toHaveBeenCalledTimes(2);

    setNow(500);
    bridge.setTemporal({
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [secondId],
      futureEntityIds: [futureId, firstId],
    });
    expect(bridge.createFrame(false).timing.activeEntityEnteredAt).toEqual({ [secondId]: 400 });
    expect(now).toHaveBeenCalledTimes(2);

    setNow(600);
    bridge.setTemporal({
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [firstId, secondId],
      futureEntityIds: [futureId],
    });
    expect(bridge.createFrame(false).timing.activeEntityEnteredAt).toEqual({
      [firstId]: 600,
      [secondId]: 400,
    });
    expect(now).toHaveBeenCalledTimes(3);
  });

  it('changes snapshot timing without restarting unchanged active-entry timestamps', () => {
    const { graph, bridge, setNow } = makeHarness();
    const activeId = graph.nodes()[0];
    setNow(700);
    bridge.setTemporal({
      isPlaying: false,
      playbackRate: 1,
      activeEntityIds: [activeId],
      futureEntityIds: [],
    });
    setNow(800);
    bridge.setView(makeInitial(graph, { snapshotGeneration: 2 }));

    const timing = bridge.createFrame(false).timing;
    expect(timing.snapshotChangedAt).toBe(800);
    expect(timing.activeEntityEnteredAt[activeId]).toBe(700);
  });

  it('projects every visible node exactly once from current graph and renderer state without DPR scaling', () => {
    const { graph, renderer, bridge } = makeHarness();
    const edgeId = activityEdgeId(graph);
    const [sourceId, targetId] = graph.extremities(edgeId);
    bridge.setView(makeInitial(graph, {
      visibleNodeIds: new Set([sourceId, targetId]),
      prioritizedEdgeIds: [edgeId],
    }));

    renderer.offsetX = 10;
    renderer.offsetY = 20;
    renderer.pixelRatio = 2;
    const beforeRevision = bridge.captureRevision();
    const first = bridge.createFrame(true);
    expect(first.cameraMoving).toBe(true);
    expect(first.pixelRatio).toBe(2);
    expect(renderer.projected).toHaveLength(2);
    expect(first.edges[0]).toMatchObject({
      sourceX: first.nodes.find((node) => node.id === sourceId)!.x,
      sourceY: first.nodes.find((node) => node.id === sourceId)!.y,
      targetX: first.nodes.find((node) => node.id === targetId)!.x,
      targetY: first.nodes.find((node) => node.id === targetId)!.y,
    });

    renderer.projected.length = 0;
    renderer.offsetX = 110;
    renderer.width = 900;
    graph.setNodeAttribute(sourceId, 'x', graph.getNodeAttribute(sourceId, 'x') + 5);
    const second = bridge.createFrame(false);
    expect(second.width).toBe(900);
    expect(second.nodes.find((node) => node.id === sourceId)!.x).not.toBe(
      first.nodes.find((node) => node.id === sourceId)!.x,
    );
    expect(second.edges[0].sourceX).toBe(second.nodes.find((node) => node.id === sourceId)!.x);
    expect(renderer.projected).toHaveLength(2);
    expect(bridge.captureRevision()).toEqual(beforeRevision);
  });

  it('orders frame nodes and eligible edges deterministically with selected priority winning over hover', () => {
    const { graph, bridge } = makeHarness();
    const selected = repositoryId(graph);
    const incidentEdges = graph.edges(selected).slice(0, 2);
    const hovered = graph.opposite(selected, incidentEdges[0]);
    bridge.setView(makeInitial(graph, { prioritizedEdgeIds: [...incidentEdges].reverse() }));
    bridge.setInteraction({ selectedEntityId: selected, hoveredEntityId: hovered });

    const frame = bridge.createFrame(false);
    expect(frame.nodes.map(({ id }) => id)).toEqual([...frame.nodes.map(({ id }) => id)].sort());
    expect(frame.edges.map(({ id }) => id)).toEqual([...frame.edges.map(({ id }) => id)].sort());
    for (const edge of frame.edges.filter(({ id }) => incidentEdges.includes(id))) {
      expect(edge.priority).toBe(1);
    }
  });

  it('uses Orbit Map activity and explicit paths as priority-three eligibility', () => {
    const { graph, bridge } = makeHarness();
    const activityId = activityEdgeId(graph);
    const unrelated = graph.edges().find((id) => id !== activityId && graph.getEdgeAttribute(id, 'type') !== 'activityOf')!;

    expect(bridge.createFrame(false).edges.some(({ id, priority }) => id === activityId && priority === 3)).toBe(true);
    expect(bridge.createFrame(false).edges.some(({ id }) => id === unrelated)).toBe(false);

    bridge.setView(makeInitial(graph, { mode: 'blueprint', prioritizedEdgeIds: [unrelated] }));
    expect(bridge.createFrame(false).edges.find(({ id }) => id === unrelated)?.priority).toBe(3);

  });

  it('deep-freezes frames, records, transition snapshots, and never retains mutable caller collections', () => {
    const { graph, bridge } = makeHarness();
    const visible = new Set(graph.nodes().slice(0, 3));
    const prioritized = [graph.edges()[0]];
    bridge.setView(makeInitial(graph, { visibleNodeIds: visible, prioritizedEdgeIds: prioritized }));
    visible.clear();
    prioritized.length = 0;
    const transition = {
      layout: 'galaxy' as const,
      generation: 1,
      reducedMotion: false,
      animated: true,
      startedAt: 900,
    };
    bridge.setTransition(transition);
    transition.startedAt = 901;

    const frame = bridge.createFrame(false);
    expect(frame.nodes).toHaveLength(3);
    expect(frame.prioritizedEdgeIds).toEqual([graph.edges()[0]]);
    expect(frame.transition?.startedAt).toBe(900);
    expect(Object.isFrozen(frame)).toBe(true);
    expect(Object.isFrozen(frame.nodes)).toBe(true);
    expect(Object.isFrozen(frame.nodes[0])).toBe(true);
    expect(Object.isFrozen(frame.edges)).toBe(true);
    expect(Object.isFrozen(frame.temporal)).toBe(true);
    expect(Object.isFrozen(frame.timing)).toBe(true);
    expect(Object.isFrozen(frame.timing.activeEntityEnteredAt)).toBe(true);
    expect(Object.isFrozen(frame.transition)).toBe(true);
  });

  it('content-compares transitions, clears them as a change, and invalidates every capture on destroy', () => {
    const { bridge } = makeHarness();
    const transition = {
      layout: 'blueprint' as const,
      generation: 2,
      reducedMotion: false,
      animated: true,
      startedAt: 1000,
    };
    const first = bridge.setTransition(transition);
    const duplicate = bridge.setTransition({ ...transition });
    expect(duplicate.interactionRevision).toBe(first.interactionRevision);

    const cleared = bridge.setTransition();
    expect(cleared.interactionRevision).toBe(first.interactionRevision + 1);
    const captured = bridge.captureRevision();
    bridge.destroy();
    bridge.destroy();
    expect(bridge.isCurrent(captured)).toBe(false);
  });
});
