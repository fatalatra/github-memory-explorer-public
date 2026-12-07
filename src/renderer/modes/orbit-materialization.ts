import type { EntityType, ExplorerState, Point, SnapshotV2 } from '../../shared/contracts';
import { createGraph } from '../graph/create-graph';
import {
  suppressedHubTransitIds,
  type HubTransitSuppressionOptions,
} from '../graph/neighborhood';
import { RENDER_BUDGETS, type SemanticTier } from '../graph/render-projection';
import { materializeTier } from '../graph/semantic-lod';
import { filterEligibleEntityIds } from './galaxy-model';
import { layoutOrbitSnapshot } from './orbit-layout';

export interface OrbitMoreAggregate {
  readonly hiddenNodeCount: number;
  readonly hiddenEdgeCount: number;
}

export interface OrbitRenderSet {
  readonly tier: SemanticTier;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly structuralEdgeIds: readonly string[];
  readonly labelIds: readonly string[];
  readonly positions: Readonly<Record<string, Readonly<Point>>>;
  readonly more: OrbitMoreAggregate;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isStructuralEdge(type: SnapshotV2['relationships'][number]['type']): boolean {
  return type === 'contains';
}

function queryIds(snapshot: SnapshotV2, query: string): ReadonlySet<string> {
  const normalized = query.trim().toLocaleLowerCase();
  if (normalized.length === 0) return new Set();
  return new Set(snapshot.entities
    .filter((entity) => [entity.id, entity.label, entity.summary, entity.path]
      .some((value) => value?.toLocaleLowerCase().includes(normalized) ?? false))
    .map((entity) => entity.id));
}

export function relationshipDepths(
  snapshot: SnapshotV2,
  selectedId: string | undefined,
  depth: ExplorerState['focusDepth'],
  hubTransit?: HubTransitSuppressionOptions,
): Readonly<Record<string, number | undefined>> {
  if (selectedId === undefined) return Object.freeze({});
  const graph = createGraph(snapshot);
  if (!graph.hasNode(selectedId)) return Object.freeze({});
  const suppressedHubs = suppressedHubTransitIds(graph, new Set([selectedId]), hubTransit);
  const limit = depth === 'all' ? Number.POSITIVE_INFINITY : depth;
  const values: Record<string, number | undefined> = { [selectedId]: 0 };
  let frontier = [selectedId];
  let currentDepth = 0;
  while (frontier.length > 0 && currentDepth < limit) {
    const next = new Set<string>();
    for (const nodeId of frontier.sort(compareIds)) {
      if (suppressedHubs?.has(nodeId)) continue;
      for (const neighborId of graph.neighbors(nodeId).sort(compareIds)) {
        if (values[neighborId] === undefined) {
          values[neighborId] = currentDepth + 1;
          next.add(neighborId);
        }
      }
    }
    frontier = [...next];
    currentDepth += 1;
  }
  return Object.freeze(values);
}

function mandatoryIds(
  state: ExplorerState,
  search: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set<string>([
    state.selectedEntityId,
    state.temporaryRevealEntityId,
    ...search,
  ].filter((id): id is string => id !== undefined));
}

function priorityIds(
  mandatory: ReadonlySet<string>,
  depths: Readonly<Record<string, number | undefined>>,
): ReadonlySet<string> {
  const ids = new Set(mandatory);
  for (const [id, depth] of Object.entries(depths)) if (depth !== undefined) ids.add(id);
  return ids;
}

/**
 * Structural backbone that must survive every overview: owner, domains, and
 * repositories. They join the mandatory lane (budget- and rank-proof) so an
 * overview never collapses to a tiny cross while high-degree leaf nodes crowd
 * the budget.
 */
const OVERVIEW_BACKBONE_TYPES: ReadonlySet<EntityType> = new Set(['owner', 'domain', 'repository']);

/** Code-content types considered for overview/structural tiers. */
const CODE_CONTENT_TYPES: ReadonlySet<EntityType> = new Set(['file', 'module', 'artifact']);

/**
 * IDs of code-content nodes directly contained by a repository — the
 * "top level" of a code graph (Graphify import links repository → contains →
 * file). Deeper symbols stay for structural/focus tiers.
 */
function topLevelCodeIds(snapshot: SnapshotV2): ReadonlySet<string> {
  const typeById = new Map(snapshot.entities.map((entity) => [entity.id, entity.type]));
  const ids = new Set<string>();
  for (const relationship of snapshot.relationships) {
    if (relationship.type !== 'contains') continue;
    if (typeById.get(relationship.source) !== 'repository') continue;
    const targetType = typeById.get(relationship.target);
    if (targetType !== undefined && CODE_CONTENT_TYPES.has(targetType)) ids.add(relationship.target);
  }
  return ids;
}

function tierCandidates(
  snapshot: SnapshotV2,
  eligibleIds: ReadonlySet<string>,
  tier: SemanticTier,
  required: ReadonlySet<string>,
): readonly string[] {
  const topLevel = tier === 'overview' ? topLevelCodeIds(snapshot) : undefined;
  const visible = snapshot.entities.filter((entity) => eligibleIds.has(entity.id));
  const included = visible.filter((entity) => {
    if (required.has(entity.id)) return true;
    if (tier === 'focus') return true;
    if (tier === 'structural') {
      return OVERVIEW_BACKBONE_TYPES.has(entity.type) || CODE_CONTENT_TYPES.has(entity.type);
    }
    return OVERVIEW_BACKBONE_TYPES.has(entity.type) || topLevel!.has(entity.id);
  });
  return Object.freeze(included.map((entity) => entity.id).sort(compareIds));
}

function materializedPositions(
  layout: Readonly<Record<string, Readonly<Point>>>,
  nodeIds: readonly string[],
): Readonly<Record<string, Readonly<Point>>> {
  return Object.freeze(Object.fromEntries(nodeIds.map((id) => [id, layout[id]!])));
}

/**
 * Stable key for the state that changes the render projection. Hover, camera
 * motion, panel state, and visual preferences intentionally do not participate.
 */
export function orbitMaterializationKey(state: ExplorerState): string {
  return JSON.stringify({
    selectedEntityId: state.selectedEntityId,
    temporaryRevealEntityId: state.temporaryRevealEntityId,
    focusDepth: state.focusDepth,
    query: state.query,
    structuralScope: state.structuralScope,
    filters: state.filters,
  });
}

/**
 * Builds the logical Orbit render set. Ordinary candidates stay within the
 * configured budgets; selected, temporarily revealed, and search-matched IDs
 * are mandatory and are never discarded merely because a budget is full. At
 * the overview tier the backbone (owner, domains, repositories) is mandatory
 * as well, so the top-level map always shows every repository plus a budgeted
 * sample of code content; at the structural tier the backbone gets rank
 * priority within the regular budget.
 */
export function materializeOrbit(
  snapshot: SnapshotV2,
  state: ExplorerState,
  tier: SemanticTier,
  layout = layoutOrbitSnapshot(snapshot),
  hubTransit?: HubTransitSuppressionOptions,
  extraRequiredIds?: ReadonlySet<string>,
): OrbitRenderSet {
  const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));
  const search = queryIds(snapshot, state.query);
  const depths = relationshipDepths(snapshot, state.selectedEntityId, state.focusDepth, hubTransit);
  const selectedMandatory = mandatoryIds(state, search);
  const selectedRequired = priorityIds(selectedMandatory, depths);
  // Query-highlight reveal: result ids join the same mandatory/required lane
  // as temporaryRevealEntityId, so active filters cannot hide them. Unknown
  // ids simply never match snapshot.entities — no phantom nodes.
  const mandatoryBase: ReadonlySet<string> = extraRequiredIds === undefined
    ? selectedMandatory
    : new Set([...selectedMandatory, ...extraRequiredIds]);
  const requiredBase: ReadonlySet<string> = extraRequiredIds === undefined
    ? selectedRequired
    : new Set([...selectedRequired, ...extraRequiredIds]);
  const filterState: ExplorerState = {
    ...state,
    selectedEntityId: undefined,
    temporaryRevealEntityId: undefined,
    focusDepth: 1,
  };
  const allFiltered = filterEligibleEntityIds(snapshot, filterState);
  const eligibleIds = new Set([...allFiltered, ...requiredBase]);
  // Overview completeness: the structural backbone (owner, domains,
  // repositories) is mandatory at the overview tier so budgets and degree
  // ranking can never evict it from the top view; at the structural tier it
  // joins the rank-priority (required) lane inside the regular budget. Focus
  // tier keeps the pure selection-driven lane. Backbone ids still come from
  // eligibleIds, so user filters apply.
  const backboneIds = tier === 'focus'
    ? Object.freeze([] as readonly string[])
    : Object.freeze(snapshot.entities
      .filter((entity) => OVERVIEW_BACKBONE_TYPES.has(entity.type) && eligibleIds.has(entity.id))
      .map((entity) => entity.id));
  const mandatory: ReadonlySet<string> = tier === 'overview'
    ? new Set([...mandatoryBase, ...backboneIds])
    : mandatoryBase;
  const required: ReadonlySet<string> = tier === 'focus'
    ? requiredBase
    : new Set([...requiredBase, ...backboneIds]);
  const candidateIds = tierCandidates(snapshot, eligibleIds, tier, required);
  const candidateSet = new Set(candidateIds);
  const degreeById = new Map(snapshot.entities.map((entity) => [entity.id, 0]));
  for (const relationship of snapshot.relationships) {
    degreeById.set(relationship.source, (degreeById.get(relationship.source) ?? 0) + 1);
    degreeById.set(relationship.target, (degreeById.get(relationship.target) ?? 0) + 1);
  }
  const ranked = materializeTier({
    tier,
    nodes: candidateIds.map((id) => ({
      id,
      degree: degreeById.get(id) ?? 0,
      timestamp: entitiesById.get(id)?.timestamp,
      type: entitiesById.get(id)?.type,
    })),
    edges: snapshot.relationships.map((relationship) => ({
      id: relationship.id,
      source: relationship.source,
      target: relationship.target,
    })),
    selectedIds: state.selectedEntityId === undefined ? undefined : new Set([state.selectedEntityId]),
    forcedVisibleIds: required,
    relationshipDepthById: depths,
    searchIds: search,
  }).nodeIds;
  const budget = RENDER_BUDGETS[tier];
  const mandatoryNodeIds = candidateIds.filter((id) => mandatory.has(id));
  const ordinaryNodeIds = ranked.filter((id) => !mandatory.has(id));
  const ordered = [
    ...mandatoryNodeIds,
    ...ordinaryNodeIds.slice(0, Math.max(0, budget.nodes - mandatoryNodeIds.length)),
  ];
  const selectedNodeIds: string[] = [];
  const selected = new Set<string>();
  const allEdges = snapshot.relationships.filter((relationship) => (
    candidateSet.has(relationship.source) && candidateSet.has(relationship.target)
  ));
  const edgesByNode = new Map<string, typeof allEdges>();
  for (const relationship of allEdges) {
    for (const id of [relationship.source, relationship.target]) {
      const edges = edgesByNode.get(id) ?? [];
      edges.push(relationship);
      edgesByNode.set(id, edges);
    }
  }
  let renderedEdges: typeof allEdges = [];

  for (const id of ordered) {
    const connecting = (edgesByNode.get(id) ?? []).filter((relationship) => (
      selected.has(relationship.source) || selected.has(relationship.target)
    ));
    const uniqueConnecting = connecting.filter((relationship) => (
      !renderedEdges.some((existing) => existing.id === relationship.id)
    ));
    const permittedConnecting = tier === 'overview'
      ? uniqueConnecting.filter((relationship) => isStructuralEdge(relationship.type))
      : uniqueConnecting;
    if (mandatory.has(id)) {
      selected.add(id);
      selectedNodeIds.push(id);
      const remainingEdgeCapacity = Math.max(0, budget.edges - renderedEdges.length);
      renderedEdges = [
        ...renderedEdges,
        ...permittedConnecting.slice(0, remainingEdgeCapacity),
      ];
      continue;
    }
    // Overview draws structural (contains) edges only. A node whose links to
    // the already-selected set are exclusively non-structural would float
    // edgeless, so it stays hidden; a node with at least one structural link
    // is rendered with that link and its ordinary links simply stay invisible.
    const overviewOrphan = tier === 'overview'
      && permittedConnecting.length === 0
      && uniqueConnecting.length > 0;
    const nextEdgeCount = renderedEdges.length + permittedConnecting.length;
    if (overviewOrphan || nextEdgeCount > budget.edges) continue;
    selected.add(id);
    selectedNodeIds.push(id);
    renderedEdges = [...renderedEdges, ...permittedConnecting];
  }

  const edgeIds = Object.freeze(renderedEdges.map((relationship) => relationship.id).sort(compareIds));
  const structuralEdgeIds = Object.freeze(renderedEdges
    .filter((relationship) => isStructuralEdge(relationship.type))
    .map((relationship) => relationship.id)
    .sort(compareIds));
  const nodeIds = Object.freeze(selectedNodeIds);
  const labelIds = Object.freeze(nodeIds.slice(0, budget.labels));
  const allEligibleEdges = snapshot.relationships.filter((relationship) => (
    eligibleIds.has(relationship.source) && eligibleIds.has(relationship.target)
  ));
  const renderSet: OrbitRenderSet = {
    tier,
    nodeIds,
    edgeIds,
    structuralEdgeIds,
    labelIds,
    positions: materializedPositions(layout, nodeIds),
    more: Object.freeze({
      hiddenNodeCount: Math.max(0, eligibleIds.size - nodeIds.length),
      hiddenEdgeCount: Math.max(0, allEligibleEdges.length - edgeIds.length),
    }),
  };
  return Object.freeze(renderSet);
}
