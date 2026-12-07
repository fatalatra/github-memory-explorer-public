import type { ProductLayoutName } from '../../shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../graph/create-graph';
import type {
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
} from '../graph/graph-view';
import { toImmutableReadonlySet } from '../graph/neighborhood';
import {
  EMPTY_EFFECTS_TEMPORAL_STATE,
  type EffectsFrameState,
  type EffectsRevision,
  type EffectsTemporalState,
  type EffectsTimingState,
  type EffectViewportEdge,
  type EffectViewportNode,
} from './effects-types';

export interface EffectsRendererPort {
  getDimensions(): { width: number; height: number };
  getRenderParams(): { pixelRatio: number };
  graphToViewport(point: { x: number; y: number }): { x: number; y: number };
  scaleSize(size: number): number;
}

export interface EffectsViewInput {
  readonly snapshotGeneration: number;
  readonly mode: ProductLayoutName;
  readonly visibleNodeIds: ReadonlySet<string>;
  readonly prioritizedEdgeIds: readonly string[];
  readonly reducedMotion: boolean;
}

export interface EffectsInteractionInput {
  readonly selectedEntityId?: string;
  readonly hoveredEntityId?: string;
}

export interface EffectsBridgePort {
  setView(input: EffectsViewInput): EffectsRevision;
  setInteraction(input: EffectsInteractionInput): EffectsRevision;
  setTemporal(input: EffectsTemporalState): EffectsRevision;
  setTransition(boundary?: LayoutTransitionBoundary | LayoutSettledBoundary): EffectsRevision;
  createFrame(cameraMoving: boolean): EffectsFrameState;
  captureRevision(): EffectsRevision;
  isCurrent(revision: EffectsRevision): boolean;
  destroy(): void;
}

export interface EffectsBridgeDependencies {
  readonly now: () => number;
}

export type EffectsBridgeFactory = (
  graph: MemoryGraph,
  renderer: EffectsRendererPort,
  initial: EffectsViewInput,
  dependencies: EffectsBridgeDependencies,
) => EffectsBridgePort;

type TransitionBoundary = LayoutTransitionBoundary | LayoutSettledBoundary;

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function freezeStrings(values: Iterable<string>): readonly string[] {
  return Object.freeze([...values]);
}

function canonicalVisibleNodeIds(graph: MemoryGraph, values: ReadonlySet<string>): readonly string[] {
  return freezeStrings([...values].filter((id) => graph.hasNode(id)).sort());
}

function canonicalPrioritizedEdgeIds(graph: MemoryGraph, values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of values) {
    if (!seen.has(id) && graph.hasEdge(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return freezeStrings(result);
}

function canonicalTemporalIds(graph: MemoryGraph, values: readonly string[]): readonly string[] {
  return freezeStrings([...new Set(values.filter((id) => graph.hasNode(id)))].sort());
}

function copyTransition(boundary: TransitionBoundary | undefined): TransitionBoundary | undefined {
  return boundary === undefined ? undefined : Object.freeze({ ...boundary });
}

function transitionsEqual(
  left: TransitionBoundary | undefined,
  right: TransitionBoundary | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (
    left.layout !== right.layout
    || left.generation !== right.generation
    || left.reducedMotion !== right.reducedMotion
    || left.animated !== right.animated
    || left.startedAt !== right.startedAt
  ) return false;
  const leftSettled = 'settledAt' in left;
  const rightSettled = 'settledAt' in right;
  return leftSettled === rightSettled
    && (!leftSettled || (
      left.settledAt === (right as LayoutSettledBoundary).settledAt
      && left.duration === (right as LayoutSettledBoundary).duration
    ));
}

function cloneTemporal(
  source: EffectsTemporalState,
  activeEntityIds: readonly string[],
  futureEntityIds: readonly string[],
): EffectsTemporalState {
  return Object.freeze({
    ...(source.playhead === undefined ? {} : { playhead: source.playhead }),
    isPlaying: source.isPlaying,
    playbackRate: source.playbackRate,
    activeEntityIds,
    futureEntityIds,
  });
}

function toViewportNode(
  id: string,
  attributes: MemoryNodeAttributes,
  renderer: EffectsRendererPort,
  activeIds: ReadonlySet<string>,
  futureIds: ReadonlySet<string>,
): EffectViewportNode {
  const point = renderer.graphToViewport({ x: attributes.x, y: attributes.y });
  return Object.freeze({
    id,
    entityType: attributes.type,
    x: point.x,
    y: point.y,
    radius: renderer.scaleSize(attributes.size),
    color: attributes.color,
    ...(attributes.domainId === undefined ? {} : { domainId: attributes.domainId }),
    ...(attributes.repositoryId === undefined ? {} : { repositoryId: attributes.repositoryId }),
    temporalState: activeIds.has(id) ? 'active' : futureIds.has(id) ? 'future' : 'neutral',
  });
}

function toViewportEdge(
  id: string,
  attributes: MemoryEdgeAttributes,
  sourceId: string,
  targetId: string,
  source: EffectViewportNode,
  target: EffectViewportNode,
  priority: 1 | 2 | 3,
): EffectViewportEdge {
  return Object.freeze({
    id,
    sourceId,
    targetId,
    relationshipType: attributes.type,
    confidence: attributes.confidence,
    sourceX: source.x,
    sourceY: source.y,
    targetX: target.x,
    targetY: target.y,
    priority,
  });
}

export const createEffectsBridge: EffectsBridgeFactory = (
  graph,
  renderer,
  initial,
  dependencies,
) => {
  let snapshotGeneration = initial.snapshotGeneration;
  let viewGeneration = 0;
  let interactionRevision = 0;
  let mode = initial.mode;
  let reducedMotion = initial.reducedMotion;
  let visibleNodeIds = canonicalVisibleNodeIds(graph, initial.visibleNodeIds);
  let visibleNodeIdSet = new Set(visibleNodeIds);
  let prioritizedEdgeIds = canonicalPrioritizedEdgeIds(graph, initial.prioritizedEdgeIds);
  let selectedEntityId: string | undefined;
  let hoveredEntityId: string | undefined;
  let temporal = EMPTY_EFFECTS_TEMPORAL_STATE;
  let activeEntityIdSet = new Set<string>();
  let futureEntityIdSet = new Set<string>();
  let transition: TransitionBoundary | undefined;
  let snapshotChangedAt = dependencies.now();
  let selectedChangedAt: number | undefined;
  let hoveredChangedAt: number | undefined;
  let activeEntityEnteredAt: Readonly<Record<string, number>> = Object.freeze({});
  let destroyed = false;

  const collectEligibleEdgeIds = (): readonly string[] => freezeStrings(
    graph.edges().filter((id) => {
      const [sourceId, targetId] = graph.extremities(id);
      if (!visibleNodeIdSet.has(sourceId) || !visibleNodeIdSet.has(targetId)) return false;
      const selectedIncident = selectedEntityId !== undefined
        && (sourceId === selectedEntityId || targetId === selectedEntityId);
      const hoveredIncident = hoveredEntityId !== undefined
        && (sourceId === hoveredEntityId || targetId === hoveredEntityId);
      const attributes = graph.getEdgeAttributes(id);
      return selectedIncident
        || hoveredIncident
        || prioritizedEdgeIds.includes(id)
        || (mode === 'galaxy' && attributes.type === 'activityOf');
    }).sort(),
  );
  let eligibleEdgeIds = collectEligibleEdgeIds();

  const captureRevision = (): EffectsRevision => Object.freeze({
    snapshotGeneration,
    viewGeneration,
    interactionRevision,
  });

  const setView = (input: EffectsViewInput): EffectsRevision => {
    const nextVisibleNodeIds = canonicalVisibleNodeIds(graph, input.visibleNodeIds);
    const nextVisibleNodeIdSet = new Set(nextVisibleNodeIds);
    const nextPrioritizedEdgeIds = canonicalPrioritizedEdgeIds(graph, input.prioritizedEdgeIds);
    const snapshotChanged = snapshotGeneration !== input.snapshotGeneration;
    const changed = snapshotChanged
      || mode !== input.mode
      || reducedMotion !== input.reducedMotion
      || !arraysEqual(visibleNodeIds, nextVisibleNodeIds)
      || !arraysEqual(prioritizedEdgeIds, nextPrioritizedEdgeIds);

    if (changed) {
      snapshotGeneration = input.snapshotGeneration;
      mode = input.mode;
      reducedMotion = input.reducedMotion;
      visibleNodeIds = nextVisibleNodeIds;
      visibleNodeIdSet = nextVisibleNodeIdSet;
      prioritizedEdgeIds = nextPrioritizedEdgeIds;
      viewGeneration += 1;
      const selectedHidden = selectedEntityId !== undefined && !visibleNodeIdSet.has(selectedEntityId);
      const hoveredHidden = hoveredEntityId !== undefined && !visibleNodeIdSet.has(hoveredEntityId);
      if (snapshotChanged || selectedHidden || hoveredHidden) {
        const changedAt = dependencies.now();
        if (snapshotChanged) snapshotChangedAt = changedAt;
        if (selectedHidden) {
          selectedEntityId = undefined;
          selectedChangedAt = changedAt;
        }
        if (hoveredHidden) {
          hoveredEntityId = undefined;
          hoveredChangedAt = changedAt;
        }
        if (selectedHidden || hoveredHidden) interactionRevision += 1;
      }
      eligibleEdgeIds = collectEligibleEdgeIds();
    }
    return captureRevision();
  };

  const setInteraction = (input: EffectsInteractionInput): EffectsRevision => {
    const nextSelected = input.selectedEntityId !== undefined
      && visibleNodeIdSet.has(input.selectedEntityId)
      ? input.selectedEntityId
      : undefined;
    const nextHovered = input.hoveredEntityId !== undefined
      && visibleNodeIdSet.has(input.hoveredEntityId)
      ? input.hoveredEntityId
      : undefined;
    const selectedChanged = nextSelected !== selectedEntityId;
    const hoveredChanged = nextHovered !== hoveredEntityId;
    if (selectedChanged || hoveredChanged) {
      const changedAt = dependencies.now();
      selectedEntityId = nextSelected;
      hoveredEntityId = nextHovered;
      if (selectedChanged) selectedChangedAt = changedAt;
      if (hoveredChanged) hoveredChangedAt = changedAt;
      interactionRevision += 1;
      eligibleEdgeIds = collectEligibleEdgeIds();
    }
    return captureRevision();
  };

  const setTemporal = (input: EffectsTemporalState): EffectsRevision => {
    const nextActiveIds = canonicalTemporalIds(graph, input.activeEntityIds);
    const nextActiveSet = new Set(nextActiveIds);
    const nextFutureIds = freezeStrings(
      canonicalTemporalIds(graph, input.futureEntityIds).filter((id) => !nextActiveSet.has(id)),
    );
    const activeChanged = !arraysEqual(temporal.activeEntityIds, nextActiveIds);
    const futureChanged = !arraysEqual(temporal.futureEntityIds, nextFutureIds);
    const scalarChanged = temporal.playhead !== input.playhead
      || temporal.isPlaying !== input.isPlaying
      || temporal.playbackRate !== input.playbackRate;

    if (activeChanged || futureChanged || scalarChanged) {
      if (activeChanged) {
        const enteredIds = nextActiveIds.filter((id) => !activeEntityIdSet.has(id));
        const enteredAt = enteredIds.length > 0 ? dependencies.now() : undefined;
        const nextEnteredAt: Record<string, number> = {};
        for (const id of nextActiveIds) {
          const existing = activeEntityEnteredAt[id];
          nextEnteredAt[id] = existing ?? enteredAt!;
        }
        activeEntityEnteredAt = Object.freeze(nextEnteredAt);
        activeEntityIdSet = nextActiveSet;
      }
      if (futureChanged) futureEntityIdSet = new Set(nextFutureIds);
      temporal = cloneTemporal(
        input,
        activeChanged ? nextActiveIds : temporal.activeEntityIds,
        futureChanged ? nextFutureIds : temporal.futureEntityIds,
      );
      interactionRevision += 1;
      if (activeChanged) eligibleEdgeIds = collectEligibleEdgeIds();
    }
    return captureRevision();
  };

  const setTransition = (boundary?: TransitionBoundary): EffectsRevision => {
    const next = copyTransition(boundary);
    if (!transitionsEqual(transition, next)) {
      transition = next;
      interactionRevision += 1;
    }
    return captureRevision();
  };

  const createFrame = (cameraMoving: boolean): EffectsFrameState => {
    const { width, height } = renderer.getDimensions();
    const { pixelRatio } = renderer.getRenderParams();
    const nodes = visibleNodeIds
      .filter((id) => graph.hasNode(id))
      .map((id) => toViewportNode(
        id,
        graph.getNodeAttributes(id),
        renderer,
        activeEntityIdSet,
        futureEntityIdSet,
      ));
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const prioritizedSet = new Set(prioritizedEdgeIds);
    const edges: EffectViewportEdge[] = [];

    for (const id of eligibleEdgeIds) {
      if (!graph.hasEdge(id)) continue;
      const [sourceId, targetId] = graph.extremities(id);
      const source = nodeById.get(sourceId);
      const target = nodeById.get(targetId);
      if (source === undefined || target === undefined) continue;
      const selectedIncident = selectedEntityId !== undefined
        && (sourceId === selectedEntityId || targetId === selectedEntityId);
      const hoveredIncident = hoveredEntityId !== undefined
        && (sourceId === hoveredEntityId || targetId === hoveredEntityId);
      const attributes = graph.getEdgeAttributes(id);
      const prioritized = prioritizedSet.has(id);
      const galaxyActivity = mode === 'galaxy' && attributes.type === 'activityOf';
      const priority: 1 | 2 | 3 | undefined = selectedIncident
        ? 1
        : hoveredIncident
          ? 2
          : prioritized || galaxyActivity
            ? 3
            : undefined;
      if (priority !== undefined) {
        edges.push(toViewportEdge(id, attributes, sourceId, targetId, source, target, priority));
      }
    }

    const neighborhood = selectedEntityId !== undefined
      && visibleNodeIdSet.has(selectedEntityId)
      && graph.hasNode(selectedEntityId)
      ? [selectedEntityId, ...graph.neighbors(selectedEntityId)]
        .filter((id) => visibleNodeIdSet.has(id))
      : [];
    const timing: EffectsTimingState = Object.freeze({
      snapshotChangedAt,
      ...(selectedChangedAt === undefined ? {} : { selectedChangedAt }),
      ...(hoveredChangedAt === undefined ? {} : { hoveredChangedAt }),
      activeEntityEnteredAt,
    });

    return Object.freeze({
      snapshotGeneration,
      viewGeneration,
      interactionRevision,
      mode,
      reducedMotion,
      width,
      height,
      pixelRatio,
      cameraMoving,
      nodes: Object.freeze(nodes),
      edges: Object.freeze(edges),
      selectedEntityId,
      hoveredEntityId,
      neighborIds: toImmutableReadonlySet(neighborhood),
      prioritizedEdgeIds,
      temporal,
      timing,
      ...(transition === undefined ? {} : { transition }),
    });
  };

  return Object.freeze({
    setView,
    setInteraction,
    setTemporal,
    setTransition,
    createFrame,
    captureRevision,
    isCurrent(revision: EffectsRevision): boolean {
      return !destroyed
        && revision.snapshotGeneration === snapshotGeneration
        && revision.viewGeneration === viewGeneration
        && revision.interactionRevision === interactionRevision;
    },
    destroy(): void {
      destroyed = true;
    },
  });
};
