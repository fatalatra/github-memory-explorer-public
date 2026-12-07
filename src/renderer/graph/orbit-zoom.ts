/**
 * Zoom-responsive Orbit visibility ("zoom in shows more detail", Obsidian /
 * Graphify style). Two pure mechanisms, both keyed off the Sigma camera ratio
 * (zoom% = 100 / ratio; ratio 1 is the overview):
 *
 * 1. `orbitZoomedScreenSize` — beyond the overview the per-type screen caps
 *    grow with the zoom (`growth = ratio^-0.75`), so nodes actually get
 *    bigger instead of staying pinned at the Dense Instrument overview caps
 *    (owner 11 / domain 9 / repository 5.5 / rest 3.2 px). At ratio >= 1 the
 *    result is byte-identical to the legacy behavior, so the overview never
 *    changes.
 *
 * 2. Viewport anchoring — past `ORBIT_VIEWPORT_ANCHOR_MIN_SCALE` the view
 *    unions the nodes nearest to the viewport into the render set (the world
 *    layout is a sparse hollow ring, so a deep zoom can otherwise land on
 *    pure void), and reports the globally nearest node when the viewport
 *    contains none at all, so the caller can move the camera to real content.
 *    The materialized tier sets stay untouched; anchoring only ever adds.
 */

export const ORBIT_ZOOM_GROWTH_EXPONENT = 0.75;
/**
 * Edges stay slimmer than nodes at deep zoom (they frame the view, they are
 * not the content): growth exponent 0.5 gives ~1.9 px confirmed edges at the
 * deepest zoom instead of the node-like ~4 px.
 */
export const ORBIT_ZOOM_EDGE_GROWTH_EXPONENT = 0.5;
/** Matches minCameraRatio 0.055: (1 / 0.055)^0.75 ~= 8.8, so the clamp rests. */
export const ORBIT_ZOOM_MAX_GROWTH = 9;

export const ORBIT_VIEWPORT_ANCHOR_MIN_SCALE = 2;
/** Hysteresis band so boundary zooms do not flicker the anchor set. */
export const ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE = 1.85;
export const ORBIT_VIEWPORT_ANCHOR_NODE_LIMIT = 24;
export const ORBIT_VIEWPORT_ANCHOR_EDGE_LIMIT = 64;
/** Nodes this far outside the viewport still count as "in view" (no void). */
export const ORBIT_VIEWPORT_VOID_MARGIN_RATIO = 0.12;

/**
 * Zoom growth multiplier for Orbit screen sizes. Exactly 1 at and beyond the
 * overview (ratio >= 1), rising with `ratio^-exponent` on zoom-in, clamped so
 * the deepest reachable zoom (minCameraRatio 0.055) stays bounded. Nodes use
 * the default exponent (0.75); edges pass the slimmer edge exponent.
 */
export function orbitZoomGrowth(
  ratio: number,
  exponent: number = ORBIT_ZOOM_GROWTH_EXPONENT,
): number {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return 1;
  return Math.min(ORBIT_ZOOM_MAX_GROWTH, (1 / ratio) ** exponent);
}

/**
 * Effective on-screen size (px) for an Orbit node/edge of graph-space `size`
 * under the legacy per-type screen `cap`. `rawScreen` is Sigma's own scaling
 * (`renderer.scaleSize(size)`). At the overview this is `min(rawScreen, cap)`
 * — the exact legacy discipline; on zoom-in both the floor and the ceiling
 * scale with `orbitZoomGrowth`, so nodes grow smoothly and never pop.
 */
export function orbitZoomedScreenSize(
  size: number,
  cap: number,
  ratio: number,
  rawScreen: number,
  exponent?: number,
): number {
  const growth = orbitZoomGrowth(ratio, exponent);
  if (growth === 1) return Math.min(rawScreen, cap);
  return Math.min(size, cap) * growth;
}

/**
 * Hysteresis gate for viewport anchoring: activates once the zoom scale
 * (1 / ratio) reaches `ORBIT_VIEWPORT_ANCHOR_MIN_SCALE`, stays active until it
 * falls back below `ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE`.
 */
export function resolveViewportAnchorActive(scale: number, currentlyActive: boolean): boolean {
  if (!Number.isFinite(scale)) return currentlyActive;
  if (currentlyActive) return scale >= ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE - 1e-9;
  return scale >= ORBIT_VIEWPORT_ANCHOR_MIN_SCALE - 1e-9;
}

export interface ViewportAnchorCandidate {
  readonly id: string;
  /** Viewport-space coordinates (px); may lie outside the viewport. */
  readonly x: number;
  readonly y: number;
}

export interface ViewportAnchorSelection {
  /**
   * Candidates inside the viewport (plus the void margin), nearest to the
   * center first, capped at the node limit. Empty only when the viewport is a
   * true void — then `nearestId` is set instead.
   */
  readonly inViewIds: readonly string[];
  /** Globally nearest candidate when the viewport contains none. */
  readonly nearestId?: string;
}

function compareCandidateDistance(
  centerX: number,
  centerY: number,
): (left: ViewportAnchorCandidate, right: ViewportAnchorCandidate) => number {
  return (left, right) => {
    const leftDistance = (left.x - centerX) ** 2 + (left.y - centerY) ** 2;
    const rightDistance = (right.x - centerX) ** 2 + (right.y - centerY) ** 2;
    if (leftDistance !== rightDistance) return leftDistance - rightDistance;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  };
}

/**
 * Ranks viewport candidates for anchoring. Deterministic: distance to the
 * viewport center, then id. `inViewIds` covers the viewport inflated by
 * `ORBIT_VIEWPORT_VOID_MARGIN_RATIO` of its smaller side; when no candidate
 * falls inside, `nearestId` names the globally nearest one so the caller can
 * anchor the camera to real content instead of showing a black void.
 */
export function selectViewportAnchorNodes(
  candidates: readonly ViewportAnchorCandidate[],
  width: number,
  height: number,
  limit: number = ORBIT_VIEWPORT_ANCHOR_NODE_LIMIT,
): ViewportAnchorSelection {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new TypeError('viewport dimensions must be positive finite numbers');
  }
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError('anchor node limit must be a positive safe integer');
  }
  const centerX = width / 2;
  const centerY = height / 2;
  const byDistance = compareCandidateDistance(centerX, centerY);
  const ordered = [...candidates].sort(byDistance);
  const margin = Math.min(width, height) * ORBIT_VIEWPORT_VOID_MARGIN_RATIO;
  const inViewIds = ordered
    .filter((candidate) => (
      candidate.x >= -margin && candidate.x <= width + margin
      && candidate.y >= -margin && candidate.y <= height + margin
    ))
    .slice(0, limit)
    .map((candidate) => candidate.id);
  if (inViewIds.length > 0) return Object.freeze({ inViewIds: Object.freeze(inViewIds) });
  const nearest = ordered[0];
  return Object.freeze({
    inViewIds: Object.freeze([]),
    nearestId: nearest?.id,
  });
}

export interface ViewportAnchorEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

/**
 * Deterministic anchor edge set: edges touching at least one anchor node with
 * both endpoints inside the effective (materialized ∪ anchor) node set,
 * sorted by id and capped at `ORBIT_VIEWPORT_ANCHOR_EDGE_LIMIT`. Keeping both
 * endpoints inside the render set is what lets the result pass through the
 * Orbit hit model unchanged (hit-set ≡ render-set).
 */
export function selectViewportAnchorEdges(
  edges: readonly ViewportAnchorEdge[],
  nodeIds: ReadonlySet<string>,
  anchorNodeIds: ReadonlySet<string>,
  limit: number = ORBIT_VIEWPORT_ANCHOR_EDGE_LIMIT,
): readonly string[] {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TypeError('anchor edge limit must be a non-negative safe integer');
  }
  const selected = edges
    .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .filter((edge) => anchorNodeIds.has(edge.source) || anchorNodeIds.has(edge.target))
    .map((edge) => edge.id)
    .sort();
  return Object.freeze(selected.slice(0, limit));
}
