import type { Confidence, Relationship } from '../../shared/contracts';

/**
 * P0.1 trust layer — Graphify-style confidence/provenance on edges.
 *
 * Every edge must explain its origin instead of lying by omission
 * (graphify_vs_explorer.md §6.1 P0.1). The SnapshotV2 contract already
 * carries `confidence: confirmed/inferred` + `sourceRef`; this module maps
 * that onto the Graphify trust vocabulary EXTRACTED / INFERRED / AMBIGUOUS
 * without touching contracts.ts (additive only — the main-process pipeline
 * relies on the current types).
 *
 * Dense Instrument discipline: confidence is expressed through restraint —
 * solid/dashed/dim line intent and muted alpha/size scales. No glow, no neon.
 * Sigma's WebGL edge program cannot dash lines, so `lineStyle` is metadata
 * for the Inspector/HUD legend and a future custom edge program; the Sigma
 * edgeReducer applies the alpha/size scales deterministically.
 */
export type EdgeTrustBadge = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS';
export type EdgeTrustLineStyle = 'solid' | 'dashed' | 'dim';

export interface EdgeTrustStyle {
  readonly badge: EdgeTrustBadge;
  readonly lineStyle: EdgeTrustLineStyle;
  /** Multiplier on the state-based edge color alpha (1 = unchanged). */
  readonly alphaScale: number;
  /** Multiplier on the state-based edge size (1 = unchanged). */
  readonly sizeScale: number;
}

const EXTRACTED_STYLE: EdgeTrustStyle = Object.freeze({
  badge: 'EXTRACTED',
  lineStyle: 'solid',
  alphaScale: 1,
  sizeScale: 1,
});

const INFERRED_STYLE: EdgeTrustStyle = Object.freeze({
  badge: 'INFERRED',
  lineStyle: 'dashed',
  alphaScale: 0.72,
  sizeScale: 0.85,
});

const AMBIGUOUS_STYLE: EdgeTrustStyle = Object.freeze({
  badge: 'AMBIGUOUS',
  lineStyle: 'dim',
  alphaScale: 0.5,
  sizeScale: 0.7,
});

/**
 * Resolve the trust style for an edge confidence value. Anything missing or
 * unexpected degrades to AMBIGUOUS — the Graphify "flag for a human" tier —
 * rather than being silently promoted to a trustworthy rendering.
 */
export function resolveEdgeTrustStyle(confidence: Confidence | null | undefined): EdgeTrustStyle {
  if (confidence === 'confirmed') return EXTRACTED_STYLE;
  if (confidence === 'inferred') return INFERRED_STYLE;
  return AMBIGUOUS_STYLE;
}

export const UNKNOWN_SOURCE_REF = 'unknown source';

export interface EdgeProvenanceInput {
  readonly type: Relationship['type'];
  readonly confidence?: Confidence | null;
  readonly sourceRef?: string | null;
}

/**
 * Format the provenance line shown in the Inspector/HUD:
 * `contains [EXTRACTED] · file.py L13`. A missing source reference is called
 * out explicitly instead of being dropped from the sentence.
 */
export function formatEdgeProvenance(edge: EdgeProvenanceInput): string {
  const trust = resolveEdgeTrustStyle(edge.confidence);
  const sourceRef = edge.sourceRef?.trim();
  const origin = sourceRef === undefined || sourceRef === '' ? UNKNOWN_SOURCE_REF : sourceRef;
  return `${edge.type} [${trust.badge}] · ${origin}`;
}
