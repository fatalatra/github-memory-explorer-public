import type { ExplorerState, SnapshotV2 } from '../../shared/contracts';

export type SemanticTier = 'overview' | 'structural' | 'focus';

export interface RenderBudget {
  readonly nodes: number;
  readonly edges: number;
  readonly labels: number;
}

/**
 * Tier budgets. Sigma/WebGL renders these magnitudes trivially; the binding
 * constraint is readability, not frame time. Overview must fit the whole
 * structural backbone (owner + domains + repositories) plus a meaningful
 * sample of top-level code nodes, so it sits just below structural. Focus
 * keeps the deepest-zoom ceiling.
 */
export const RENDER_BUDGETS: Readonly<Record<SemanticTier, RenderBudget>> = Object.freeze({
  overview: Object.freeze({ nodes: 96, edges: 160, labels: 48 }),
  structural: Object.freeze({ nodes: 96, edges: 288, labels: 56 }),
  focus: Object.freeze({ nodes: 120, edges: 384, labels: 64 }),
});

export interface RenderProjection {
  readonly revision: number;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly parentById: Readonly<Record<string, string | undefined>>;
}

export interface RenderProjectionContext {
  readonly snapshot: SnapshotV2;
  readonly state: Readonly<ExplorerState>;
  readonly graphNodeIds: ReadonlySet<string>;
  readonly graphEdgeIds: ReadonlySet<string>;
}

export interface ProjectionWorkerRequest {
  readonly revision: number;
  readonly kind: 'system-layout' | 'orbit-community';
  readonly entityIds: readonly string[];
}

export interface ProjectionCommunityInfo {
  readonly name: string;
  readonly size: number;
  readonly cohesion: number;
}

export interface ProjectionWorkerResult {
  readonly revision: number;
  readonly positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly communities: Readonly<Record<string, string>>;
  /** Optional per-community metadata (name/size/cohesion) beside the node -> community map. */
  readonly communityInfo?: Readonly<Record<string, ProjectionCommunityInfo>>;
}
