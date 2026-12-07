import type {
  Confidence,
  EffectsQualityPreference,
  EntityType,
  ProductLayoutName,
  Relationship,
} from '../../shared/contracts';
import type {
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
} from '../graph/graph-view';

export type EffectsQualityTier = 'ultra' | 'balanced';
export type PixiEffectsStatus =
  | 'unmounted'
  | 'initializing'
  | 'ready'
  | 'paused'
  | 'context-lost'
  | 'fallback'
  | 'disabled'
  | 'destroyed';
export type MotionDirectorState =
  | 'idle'
  | 'active'
  | 'transitioning'
  | 'paused'
  | 'destroyed';

export interface EffectsRevision {
  readonly snapshotGeneration: number;
  readonly viewGeneration: number;
  readonly interactionRevision: number;
}

export interface EffectsTemporalState {
  readonly playhead?: string;
  readonly isPlaying: boolean;
  readonly playbackRate: 1 | 2;
  readonly activeEntityIds: readonly string[];
  readonly futureEntityIds: readonly string[];
}

export interface EffectsTimingState {
  readonly snapshotChangedAt: number;
  readonly selectedChangedAt?: number;
  readonly hoveredChangedAt?: number;
  readonly activeEntityEnteredAt: Readonly<Record<string, number>>;
}

export interface GraphEffectsState {
  readonly snapshotGeneration: number;
  readonly mode: ProductLayoutName;
  readonly qualityPreference: EffectsQualityPreference;
  readonly reducedMotion: boolean;
  readonly prioritizedEdgeIds: readonly string[];
  readonly temporal: EffectsTemporalState;
}

export interface EffectViewportNode {
  readonly id: string;
  readonly entityType: EntityType;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly color: string;
  readonly domainId?: string;
  readonly repositoryId?: string;
  readonly temporalState: 'active' | 'future' | 'neutral';
}

export interface EffectViewportEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly relationshipType: Relationship['type'];
  readonly confidence: Confidence;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly priority: 1 | 2 | 3;
}

export interface EffectsFrameState extends EffectsRevision {
  readonly mode: ProductLayoutName;
  readonly reducedMotion: boolean;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly cameraMoving: boolean;
  readonly nodes: readonly EffectViewportNode[];
  readonly edges: readonly EffectViewportEdge[];
  readonly selectedEntityId?: string;
  readonly hoveredEntityId?: string;
  readonly neighborIds: ReadonlySet<string>;
  readonly prioritizedEdgeIds: readonly string[];
  readonly temporal: EffectsTemporalState;
  readonly timing: EffectsTimingState;
  readonly transition?: LayoutTransitionBoundary | LayoutSettledBoundary;
}

export interface EffectTick {
  readonly now: number;
  readonly delta: number;
  readonly elapsed: number;
}

export interface EffectField {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly color: string;
  readonly strength: number;
}

export interface EffectStream {
  readonly edgeId: string;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly speedMs: number;
  readonly intensity: number;
  readonly orthogonal: boolean;
}

export interface EffectBurst {
  readonly id: string;
  readonly kind: 'hover' | 'selection' | 'event' | 'refresh';
  readonly x: number;
  readonly y: number;
  readonly startedAt: number;
  readonly duration: number;
  /** Runtime blend weight; profiles normally omit it. */
  readonly opacity?: number;
}

export interface EffectScene {
  readonly fields: readonly EffectField[];
  readonly streams: readonly EffectStream[];
  readonly bursts: readonly EffectBurst[];
  /** Weight applied to the retained previous scene during a mode transition. */
  readonly outgoingOpacity: number;
  /** Weight applied to the current scene during a mode transition. */
  readonly incomingOpacity: number;
  readonly ambientSpriteCount: number;
  readonly ambientSpeed: number;
  readonly parallaxPixels: number;
  /** Ambient-only viewport-motion offset. It never changes Sigma coordinates. */
  readonly parallaxOffset?: {
    readonly x: number;
    readonly y: number;
  };
  readonly sweep?: {
    readonly axis: 'x' | 'y';
    readonly position: number;
    readonly strength: number;
  };
  readonly continuous: boolean;
  readonly activeUntil?: number;
}

export interface EffectsDiagnostics {
  readonly preference: EffectsQualityPreference;
  readonly tier: EffectsQualityTier;
  readonly status: PixiEffectsStatus;
  readonly motionState: MotionDirectorState;
  readonly fieldCount: number;
  readonly streamCount: number;
  readonly ambientSpriteCount: number;
  readonly burstCount: number;
  readonly activeRafCount: 0 | 1;
  readonly errorCount: number;
  readonly maxCoordinateDriftCssPx: number;
}

export const EMPTY_EFFECTS_TEMPORAL_STATE: EffectsTemporalState = Object.freeze({
  isPlaying: false,
  playbackRate: 1,
  activeEntityIds: Object.freeze([]),
  futureEntityIds: Object.freeze([]),
});
