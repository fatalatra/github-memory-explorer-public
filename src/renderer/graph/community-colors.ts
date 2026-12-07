import type { ProjectionCommunityInfo } from './render-projection';

/**
 * Deterministic muted community palette for the Orbit community mode
 * (plan §6.3 P2.1 visual half). Colors are generated from fixed HSL triplets
 * in the Dense Instrument discipline — low saturation, mid lightness, warm
 * metal neighbourhood of BRANCH_COLORS (mode-visual-language.ts); no neon,
 * no high-saturation swatches. The same community id always hashes to the
 * same palette slot, so colors survive re-layouts and worker round-trips.
 */

type HslTriplet = readonly [hue: number, saturation: number, lightness: number];

const COMMUNITY_PALETTE_HSL: readonly HslTriplet[] = Object.freeze([
  [14, 0.36, 0.58],   // muted terracotta
  [42, 0.32, 0.55],   // muted ochre
  [78, 0.24, 0.52],   // muted olive
  [110, 0.26, 0.52],  // muted green
  [152, 0.24, 0.50],  // muted teal-green
  [185, 0.26, 0.52],  // muted cyan-teal
  [210, 0.30, 0.58],  // muted steel
  [240, 0.20, 0.58],  // muted slate
  [268, 0.18, 0.58],  // muted dusty violet
  [295, 0.20, 0.56],  // muted mauve
  [325, 0.28, 0.56],  // muted rose
  [350, 0.30, 0.56],  // muted brick
]);

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const segment = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((segment % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;
  if (segment < 1) [red, green, blue] = [chroma, x, 0];
  else if (segment < 2) [red, green, blue] = [x, chroma, 0];
  else if (segment < 3) [red, green, blue] = [0, chroma, x];
  else if (segment < 4) [red, green, blue] = [0, x, chroma];
  else if (segment < 5) [red, green, blue] = [x, 0, chroma];
  else [red, green, blue] = [chroma, 0, x];
  const offset = lightness - chroma / 2;
  const channel = (value: number): string => Math.round((value + offset) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

/** Frozen muted palette (hex), index-stable for the lifetime of the app. */
export const COMMUNITY_PALETTE: readonly string[] = Object.freeze(
  COMMUNITY_PALETTE_HSL.map(([hue, saturation, lightness]) => hslToHex(hue, saturation, lightness)),
);

/** FNV-1a 32-bit — deterministic across processes, no Math.random involvement. */
function hashCommunityId(communityId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < communityId.length; index += 1) {
    hash ^= communityId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Maps a community id to a deterministic muted palette color. `paletteSize`
 * restricts hashing to the first N palette slots (clamped to the palette
 * length) so denser presentations can trade distinctness for calm.
 */
export function communityColor(
  communityId: string,
  paletteSize: number = COMMUNITY_PALETTE.length,
): string {
  if (typeof communityId !== 'string' || communityId.length === 0) {
    throw new TypeError('communityColor: communityId must be a non-empty string');
  }
  if (!Number.isInteger(paletteSize) || paletteSize < 1) {
    throw new TypeError('communityColor: paletteSize must be a positive integer');
  }
  const size = Math.min(paletteSize, COMMUNITY_PALETTE.length);
  return COMMUNITY_PALETTE[hashCommunityId(communityId) % size]!;
}

/** Top-N rows shown by the Orbit community legend HUD. */
export const COMMUNITY_LEGEND_LIMIT = 6;

export interface CommunityLegendEntry {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly color: string;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Deterministic legend projection: largest communities first, id ascending
 * as the tie-break, colors from the same communityColor mapping the node
 * reducers use, so the HUD markers always match the tinted nodes.
 */
export function resolveCommunityLegend(
  communityInfo: Readonly<Record<string, ProjectionCommunityInfo>>,
  limit: number = COMMUNITY_LEGEND_LIMIT,
): readonly CommunityLegendEntry[] {
  if (communityInfo === null || typeof communityInfo !== 'object') {
    throw new TypeError('resolveCommunityLegend: communityInfo must be a record of community metadata');
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('resolveCommunityLegend: limit must be a positive integer');
  }
  const entries = Object.entries(communityInfo).map(([id, info]) => Object.freeze({
    id,
    name: info.name,
    size: info.size,
    color: communityColor(id),
  }));
  entries.sort((left, right) => right.size - left.size || compareIds(left.id, right.id));
  return Object.freeze(entries.slice(0, limit));
}
