import type { EdgeDisplayData, NodeDisplayData } from 'sigma/types';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from './create-graph';
import { resolveEdgeTrustStyle } from './edge-trust';
import type { GraphInteractionState, PrioritizedLabelIds } from './graph-view';
import { toImmutableReadonlySet } from './neighborhood';
import type { QueryHighlight } from './query-highlight';
import { isGodNode } from './semantic-lod';

export type AppearanceState = 'neutral' | 'dim' | 'neighbor' | 'selected' | 'query' | 'query-deep';

/**
 * Screen-space caps (px) of the Dense Instrument discipline — the same values
 * the Sigma galaxy wrapper enforces in sigma-graph-view.ts (owner 11 / domain
 * 9 / repository 5.5 / rest 3.2). God-node sizing clamps into these caps.
 */
export function orbitNodeScreenCap(type: MemoryNodeAttributes['type'] | undefined): number {
  if (type === 'owner') return 11;
  if (type === 'domain') return 9;
  if (type === 'repository') return 5.5;
  return 3.2;
}

export const GOD_NODE_SQRT_SIZE_FACTOR = 0.35;

/**
 * God nodes (see semantic-lod isGodNode) grow proportionally to the square
 * root of their degree, clamped into the per-type screen cap. Ordinary nodes
 * and mechanical hubs keep their base size. Sizing stays a pure function of
 * the node's own graphology attributes, so draw and pick geometry remain the
 * same node (hit-set ≡ render-set, no custom pick geometry).
 */
export function godNodeSize(
  baseSize: number,
  type: MemoryNodeAttributes['type'] | undefined,
  degree: number,
): number {
  if (!isGodNode(type, degree)) return baseSize;
  return Math.min(orbitNodeScreenCap(type), baseSize + Math.sqrt(degree) * GOD_NODE_SQRT_SIZE_FACTOR);
}

export interface AppearanceReducers {
  readonly nodeReducer: (
    nodeId: string,
    attributes: MemoryNodeAttributes,
  ) => Partial<NodeDisplayData>;
  readonly edgeReducer: (
    edgeId: string,
    attributes: MemoryEdgeAttributes,
  ) => Partial<EdgeDisplayData>;
}

/**
 * The Orbit adapter intentionally exposes no independent pick geometry. Sigma
 * receives the same node size for its WebGL draw and pick passes, while the
 * custom Orbit canvas is limited to the non-interactive background.
 */
export interface OrbitHitModel {
  readonly renderableNodeIds: ReadonlySet<string>;
  readonly renderableEdgeIds: ReadonlySet<string>;
  readonly drawableRadiusById: Readonly<Record<string, number>>;
  readonly pickRadiusById: Readonly<Record<string, number>>;
}

export interface OrbitRenderableSet {
  readonly nodeIds: Iterable<string>;
  readonly edgeIds: Iterable<string>;
}

export function createOrbitHitModel(
  graph: MemoryGraph,
  renderSet: OrbitRenderableSet,
): OrbitHitModel {
  const nodeIds = toImmutableReadonlySet(renderSet.nodeIds);
  const edgeIds = toImmutableReadonlySet(renderSet.edgeIds);
  const radiusById: Record<string, number> = {};

  for (const nodeId of nodeIds) {
    if (!graph.hasNode(nodeId)) throw new TypeError(`unknown Orbit node ${nodeId}`);
    const attributes = graph.getNodeAttributes(nodeId);
    const size = attributes.size;
    if (!Number.isFinite(size) || size <= 0) {
      throw new TypeError(`Orbit node ${nodeId} must have a positive finite size`);
    }
    radiusById[nodeId] = godNodeSize(size, attributes.type, graph.degree(nodeId));
  }

  for (const edgeId of edgeIds) {
    if (!graph.hasEdge(edgeId)) throw new TypeError(`unknown Orbit edge ${edgeId}`);
    const [source, target] = graph.extremities(edgeId);
    if (!nodeIds.has(source) || !nodeIds.has(target)) {
      throw new TypeError(`Orbit edge ${edgeId} connects a node outside the render set`);
    }
  }

  const radii = Object.freeze(radiusById);
  return Object.freeze({
    renderableNodeIds: nodeIds,
    renderableEdgeIds: edgeIds,
    drawableRadiusById: radii,
    pickRadiusById: radii,
  });
}

const PRIORITIZED_LABEL_Z_BASE = 10;

function copyPrioritizedLabelIds(ids: PrioritizedLabelIds | undefined): readonly string[] {
  return Object.freeze([...new Set(ids ?? [])]);
}

function activeInteractionIds(graph: MemoryGraph, interaction: GraphInteractionState): string[] {
  const values = [interaction.selectedEntityId, interaction.hoveredEntityId]
    .filter((id): id is string => id !== undefined && graph.hasNode(id));
  return [...new Set(values)];
}

export function resolveNodeAppearanceState(
  graph: MemoryGraph,
  nodeId: string,
  interaction: GraphInteractionState,
  queryHighlight?: QueryHighlight | null,
): AppearanceState {
  if (queryHighlight !== undefined && queryHighlight !== null) {
    if (queryHighlight.nodeIds.has(nodeId)) {
      return (queryHighlight.depths?.get(nodeId) ?? 0) > 0 ? 'query-deep' : 'query';
    }
    return 'dim';
  }
  const selectedId = interaction.selectedEntityId;
  const hoveredId = interaction.hoveredEntityId;
  if (selectedId !== undefined && graph.hasNode(selectedId) && nodeId === selectedId) return 'selected';
  if (selectedId === undefined && hoveredId !== undefined && graph.hasNode(hoveredId) && nodeId === hoveredId) {
    return 'selected';
  }

  const activeIds = activeInteractionIds(graph, interaction);
  if (activeIds.length === 0) return 'neutral';
  if (nodeId === hoveredId) return 'neighbor';
  if (activeIds.some((activeId) => graph.neighbors(activeId).includes(nodeId))) return 'neighbor';
  return 'dim';
}

function colorWithAlpha(color: string, alpha: number): string {
  const match = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/iu.exec(color);
  if (!match) return color;
  const [, red, green, blue] = match;
  return `rgba(${Number.parseInt(red, 16)}, ${Number.parseInt(green, 16)}, ${Number.parseInt(blue, 16)}, ${alpha})`;
}

function resolveEdgeAppearanceState(
  graph: MemoryGraph,
  edgeId: string,
  interaction: GraphInteractionState,
  queryHighlight?: QueryHighlight | null,
): AppearanceState {
  if (queryHighlight !== undefined && queryHighlight !== null) {
    return queryHighlight.edgeIds.has(edgeId) ? 'query' : 'dim';
  }
  const activeIds = activeInteractionIds(graph, interaction);
  if (activeIds.length === 0) return 'neutral';
  const [source, target] = graph.extremities(edgeId);
  if (interaction.selectedEntityId !== undefined
    && (source === interaction.selectedEntityId || target === interaction.selectedEntityId)) {
    return 'selected';
  }
  if (activeIds.some((id) => source === id || target === id)) return 'neighbor';
  const sourceState = resolveNodeAppearanceState(graph, source, interaction);
  const targetState = resolveNodeAppearanceState(graph, target, interaction);
  return sourceState === 'neighbor' && targetState === 'neighbor' ? 'neighbor' : 'dim';
}

/**
 * Ambient query highlight bridge. sigma-graph-view.ts constructs reducers
 * internally and cannot be given an extra argument, so the React layer
 * publishes the active highlight here before forcing a reducer refresh.
 * Direct callers (and tests) should prefer the explicit parameter, which
 * overrides the ambient value — including with an explicit `null`.
 */
let ambientQueryHighlight: QueryHighlight | null = null;

export function setAmbientQueryHighlight(value: QueryHighlight | null): void {
  ambientQueryHighlight = value;
}

/**
 * Ambient community-color bridge (plan §6.3 P2.1 visual). Same shape as the
 * query-highlight bridge: sigma-graph-view.ts constructs reducers internally
 * and cannot be given an extra argument, so the React layer publishes the
 * active node id -> community tint map here before forcing a reducer refresh.
 * `null` (or an absent map) keeps every reducer byte-identical to the legacy
 * appearance; the tint only ever applies in the neutral state, so selected,
 * hover/neighbor, dim, trust, god-node, and query visuals keep priority.
 */
let ambientCommunityColors: ReadonlyMap<string, string> | null = null;

export function setAmbientCommunityColors(value: ReadonlyMap<string, string> | null): void {
  ambientCommunityColors = value;
}

export function createAppearanceReducers(
  graph: MemoryGraph,
  visibleNodeIds: ReadonlySet<string>,
  interaction: GraphInteractionState,
  prioritizedLabelIds?: PrioritizedLabelIds,
  allowedLabelIds?: ReadonlySet<string>,
  visibleEdgeIds?: ReadonlySet<string>,
  queryHighlight?: QueryHighlight | null,
  communityColors?: ReadonlyMap<string, string> | null,
): AppearanceReducers {
  const highlight = queryHighlight === undefined ? ambientQueryHighlight : queryHighlight;
  const communityTints = communityColors === undefined ? ambientCommunityColors : communityColors;
  const copiedLabelIds = copyPrioritizedLabelIds(prioritizedLabelIds);
  const labelPriorityById = new Map(copiedLabelIds.map((id, index) => [id, index]));
  const prioritizedZIndex = (nodeId: string): number | undefined => {
    const index = labelPriorityById.get(nodeId);
    return index === undefined
      ? undefined
      : PRIORITIZED_LABEL_Z_BASE + copiedLabelIds.length - index;
  };
  const nodeReducer = (
    nodeId: string,
    attributes: MemoryNodeAttributes,
  ): Partial<NodeDisplayData> => {
    const position = { x: attributes.x, y: attributes.y };
    if (!visibleNodeIds.has(nodeId)) return { ...position, hidden: true };
    const state = resolveNodeAppearanceState(graph, nodeId, interaction, highlight);
    const baseSize = godNodeSize(attributes.size, attributes.type, graph.degree(nodeId));
    const suppliedZIndex = prioritizedZIndex(nodeId);
    const labelAllowed = allowedLabelIds === undefined
      || allowedLabelIds.has(nodeId)
      || state === 'selected'
      || state === 'query';
    const suppliedForceLabel = suppliedZIndex !== undefined && labelAllowed;
    if (state === 'query') {
      // Selected-like accent without the selection glow (Dense Instrument).
      return {
        ...position,
        hidden: false,
        color: attributes.color,
        size: baseSize * 1.45,
        label: attributes.label,
        forceLabel: true,
        highlighted: false,
        zIndex: copiedLabelIds.length === 0
          ? 3
          : PRIORITIZED_LABEL_Z_BASE + copiedLabelIds.length + 1,
      };
    }
    if (state === 'query-deep') {
      return {
        ...position,
        hidden: false,
        color: attributes.color,
        size: baseSize * 1.12,
        label: labelAllowed ? attributes.label : null,
        forceLabel: suppliedForceLabel,
        highlighted: false,
        zIndex: suppliedZIndex ?? 2,
      };
    }
    if (state === 'selected') {
      return {
        ...position,
        hidden: false,
        color: attributes.color,
        size: baseSize * 1.55,
        label: attributes.label,
        forceLabel: true,
        highlighted: true,
        zIndex: copiedLabelIds.length === 0
          ? 3
          : PRIORITIZED_LABEL_Z_BASE + copiedLabelIds.length + 1,
      };
    }
    if (state === 'neighbor') {
      return {
        ...position,
        hidden: false,
        color: attributes.color,
        size: baseSize * 1.12,
        label: labelAllowed ? attributes.label : null,
        forceLabel: suppliedForceLabel,
        highlighted: false,
        zIndex: suppliedZIndex ?? 2,
      };
    }
    if (state === 'dim') {
      return {
        ...position,
        hidden: false,
        color: colorWithAlpha(attributes.color, 0.28),
        size: baseSize * 0.82,
        label: suppliedForceLabel ? attributes.label : null,
        forceLabel: suppliedForceLabel,
        highlighted: false,
        zIndex: suppliedZIndex ?? 0,
      };
    }
    return {
      ...position,
      hidden: false,
      color: communityTints?.get(nodeId) ?? attributes.color,
      size: baseSize,
      label: labelAllowed ? attributes.label : null,
      forceLabel: suppliedForceLabel || (labelAllowed && attributes.type === 'owner'),
      highlighted: false,
      zIndex: suppliedZIndex ?? 1,
    };
  };

  const edgeReducer = (
    edgeId: string,
    attributes: MemoryEdgeAttributes,
  ): Partial<EdgeDisplayData> => {
    const [source, target] = graph.extremities(edgeId);
    if (!visibleNodeIds.has(source)
      || !visibleNodeIds.has(target)
      || (visibleEdgeIds !== undefined && !visibleEdgeIds.has(edgeId))) {
      return { hidden: true };
    }
    const state = resolveEdgeAppearanceState(graph, edgeId, interaction, highlight);
    // P0.1 trust layer: confidence scales presence (alpha/size) deterministically.
    // EXTRACTED (confirmed) keeps the legacy values exactly — scale factor 1.
    const trust = resolveEdgeTrustStyle(attributes.confidence);
    if (state === 'query') {
      return {
        hidden: false,
        color: colorWithAlpha(attributes.color, 0.82 * trust.alphaScale),
        size: Math.max(2.1, attributes.size * 1.8 * trust.sizeScale),
        zIndex: 3,
      };
    }
    if (state === 'selected') {
      return {
        hidden: false,
        color: colorWithAlpha(attributes.color, 0.82 * trust.alphaScale),
        size: Math.max(2.1, attributes.size * 1.8 * trust.sizeScale),
        zIndex: 3,
      };
    }
    if (state === 'neighbor') {
      return {
        hidden: false,
        color: colorWithAlpha(attributes.color, 0.45 * trust.alphaScale),
        size: Math.max(0.7, attributes.size * 1.15 * trust.sizeScale),
        zIndex: 2,
      };
    }
    if (state === 'dim') {
      return {
        hidden: false,
        // Legacy '#39404b' @ 0.1 — kept byte-identical for confirmed edges.
        color: colorWithAlpha('#39404b', 0.1 * trust.alphaScale),
        size: Math.max(0.22, attributes.size * 0.55 * trust.sizeScale),
        zIndex: 0,
      };
    }
    return {
      hidden: false,
      color: colorWithAlpha(attributes.color, 0.14 * trust.alphaScale),
      size: Math.max(0.22, attributes.size * 0.7 * trust.sizeScale),
      zIndex: 1,
    };
  };

  return Object.freeze({ nodeReducer, edgeReducer });
}
