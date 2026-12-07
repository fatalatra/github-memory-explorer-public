import type { EntityType } from '../../shared/contracts';
import {
  RENDER_BUDGETS,
  type SemanticTier,
} from './render-projection';

export { RENDER_BUDGETS } from './render-projection';
export type { SemanticTier } from './render-projection';

export interface SemanticNode {
  readonly id: string;
  readonly degree: number;
  readonly timestamp?: string;
  readonly type?: EntityType;
}

/**
 * God-node degree floor (Graphify analyze.py: god nodes start at p99 with a
 * floor of 50; Explorer uses the deterministic floor only).
 */
export const GOD_NODE_MIN_DEGREE = 50;

/**
 * Mechanical hubs accumulate degree structurally (containment/extraction
 * artifacts), not because they matter — Graphify analyze.py:100-121 noise
 * filter. They never receive god-node priority or a size boost.
 */
const MECHANICAL_HUB_TYPES: ReadonlySet<EntityType> = new Set(['file', 'artifact', 'activityBucket']);

/**
 * All entity types the snapshot schema can produce (mirror of the closed
 * union in shared/schema.ts). Anything outside this set is unrecognised data
 * and is treated as noise, never as a structural hub.
 */
const KNOWN_ENTITY_TYPES: ReadonlySet<EntityType> = new Set([
  'owner', 'domain', 'repository', 'module', 'artifact', 'file',
  'commit', 'issue', 'pullRequest', 'activityBucket',
]);

/**
 * God-node eligibility is conservative: a node with a missing or unknown type
 * is never promoted. Otherwise the noise filter would silently trust every
 * future SemanticNode producer that forgets to pass `type`.
 */
export function isGodNode(type: EntityType | undefined, degree: number): boolean {
  if (type === undefined || !KNOWN_ENTITY_TYPES.has(type)) return false;
  return degree >= GOD_NODE_MIN_DEGREE && !MECHANICAL_HUB_TYPES.has(type);
}

export interface SemanticEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

export interface MaterializeTierInput {
  readonly tier: SemanticTier;
  readonly nodes: readonly SemanticNode[];
  readonly edges: readonly SemanticEdge[];
  readonly selectedIds?: ReadonlySet<string>;
  readonly forcedVisibleIds?: ReadonlySet<string>;
  readonly relationshipDepthById?: Readonly<Record<string, number | undefined>>;
  readonly searchIds?: ReadonlySet<string>;
  readonly relevanceIds?: ReadonlySet<string>;
}

export interface MaterializedTier {
  readonly tier: SemanticTier;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly labelIds: readonly string[];
}

export const SEMANTIC_TIER_THRESHOLDS = Object.freeze({
  structural: 0.8,
  focus: 1.4,
  hysteresis: 0.04,
});

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function recency(timestamp: string | undefined): number {
  const value = timestamp === undefined ? Number.NEGATIVE_INFINITY : Date.parse(timestamp);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

function rankNodes(input: MaterializeTierInput): readonly SemanticNode[] {
  const forced = new Set<string>([
    ...(input.selectedIds ?? []),
    ...(input.forcedVisibleIds ?? []),
    ...(input.searchIds ?? []),
  ]);
  const depthById = input.relationshipDepthById ?? {};
  const relevant = new Set<string>([
    ...(input.searchIds ?? []),
    ...(input.relevanceIds ?? []),
  ]);
  const depth = (id: string): number => depthById[id] ?? Number.POSITIVE_INFINITY;

  return [...input.nodes].sort((left, right) => {
    const leftForced = forced.has(left.id);
    const rightForced = forced.has(right.id);
    const forcedOrder = Number(rightForced) - Number(leftForced);
    if (forcedOrder !== 0) return forcedOrder;
    const leftDepth = depth(left.id);
    const rightDepth = depth(right.id);
    if (leftDepth !== rightDepth) return leftDepth < rightDepth ? -1 : 1;
    const relevanceOrder = leftForced && rightForced
      ? 0
      : Number(relevant.has(right.id)) - Number(relevant.has(left.id));
    if (relevanceOrder !== 0) return relevanceOrder;
    const godOrder = Number(isGodNode(right.type, right.degree)) - Number(isGodNode(left.type, left.degree));
    if (godOrder !== 0) return godOrder;
    const leftRecency = recency(left.timestamp);
    const rightRecency = recency(right.timestamp);
    if (leftRecency !== rightRecency) return leftRecency > rightRecency ? -1 : 1;
    const degreeOrder = right.degree - left.degree;
    return degreeOrder || compareIds(left.id, right.id);
  });
}

export function materializeTier(input: MaterializeTierInput): MaterializedTier {
  const budget = RENDER_BUDGETS[input.tier];
  const nodeIds = Object.freeze(rankNodes(input).slice(0, budget.nodes).map((node) => node.id));
  const visibleNodeIds = new Set(nodeIds);
  const edgeIds = Object.freeze(
    [...input.edges]
      .filter((edge) => visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target))
      .sort((left, right) => compareIds(left.id, right.id))
      .slice(0, budget.edges)
      .map((edge) => edge.id),
  );
  const labelIds = Object.freeze(nodeIds.slice(0, budget.labels));

  return Object.freeze({
    tier: input.tier,
    nodeIds,
    edgeIds,
    labelIds,
  });
}

export function resolveSemanticTier(scale: number, currentTier?: SemanticTier): SemanticTier {
  const { structural, focus, hysteresis } = SEMANTIC_TIER_THRESHOLDS;
  const crossesUp = (threshold: number): boolean => scale >= threshold - 1e-9;
  const crossesDown = (threshold: number): boolean => scale <= threshold + 1e-9;
  if (currentTier === 'overview') return crossesUp(structural + hysteresis) ? 'structural' : 'overview';
  if (currentTier === 'focus') return crossesDown(focus - hysteresis) ? 'structural' : 'focus';
  if (currentTier === 'structural') {
    if (crossesDown(structural - hysteresis)) return 'overview';
    return crossesUp(focus + hysteresis) ? 'focus' : 'structural';
  }
  if (scale < structural) return 'overview';
  return scale < focus ? 'structural' : 'focus';
}
