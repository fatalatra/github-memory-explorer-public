import type { ProductLayoutName } from '../../shared/contracts';
import type {
  EffectsFrameState,
  EffectsQualityTier,
  EffectBurst,
  EffectScene,
  EffectTick,
  EffectViewportEdge,
  EffectViewportNode,
} from './effects-types';
import { GALAXY_EFFECT_PROFILE } from './profiles/galaxy-profile';
import { BLUEPRINT_EFFECT_PROFILE } from './profiles/blueprint-profile';

export interface ModeEffectProfile {
  readonly mode: ProductLayoutName;
  buildScene(
    frame: EffectsFrameState,
    tick: EffectTick,
    quality: EffectsQualityTier,
  ): EffectScene;
}

export interface ModeEffectProfileRegistry {
  get(mode: ProductLayoutName): ModeEffectProfile;
}

export const EFFECT_LIMITS = Object.freeze({
  ultra: Object.freeze({ ambient: 80, streams: 8, fields: 4, bursts: 16, dpr: 1 }),
  balanced: Object.freeze({ ambient: 24, streams: 4, fields: 2, bursts: 8, dpr: 1 }),
});
export const SELECTION_BURST_MS = 480;
export const HOVER_RAMP_MS = 120;
export const FILTER_DISSOLVE_MS = 180;
export const MODE_TRANSITION_MS = 260;
export const MODE_CROSSFADE_HALF_MS = 130;
export const MAX_PARALLAX_CSS_PX = 4;
export const MAX_AMBIENT_SPEED_CSS_PX_S = 6;
export const CAMERA_IDLE_MS = 160;

export function selectEligibleStreams(
  frame: EffectsFrameState,
  quality: EffectsQualityTier,
): readonly EffectViewportEdge[] {
  const limit = EFFECT_LIMITS[quality].streams;
  return Object.freeze([...frame.edges]
    .sort((left, right) => left.priority - right.priority
      || (left.confidence === right.confidence ? 0 : left.confidence === 'confirmed' ? -1 : 1)
      || left.id.localeCompare(right.id))
    .slice(0, limit));
}

export function stableHash(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function nodeById(frame: EffectsFrameState, id: string | undefined): EffectViewportNode | undefined {
  return id === undefined ? undefined : frame.nodes.find((node) => node.id === id);
}

export function isActive(now: number, startedAt: number | undefined, duration: number): startedAt is number {
  return startedAt !== undefined && now >= startedAt && now - startedAt < duration;
}

export function interactionBursts(frame: EffectsFrameState, tick: EffectTick): readonly EffectBurst[] {
  const bursts: EffectBurst[] = [];
  const selected = nodeById(frame, frame.selectedEntityId);
  if (selected !== undefined && isActive(tick.now, frame.timing.selectedChangedAt, SELECTION_BURST_MS)) {
    bursts.push(Object.freeze({
      id: `selection:${selected.id}`,
      kind: 'selection',
      x: selected.x,
      y: selected.y,
      startedAt: frame.timing.selectedChangedAt,
      duration: SELECTION_BURST_MS,
    }));
  }
  const hovered = nodeById(frame, frame.hoveredEntityId);
  if (hovered !== undefined && isActive(tick.now, frame.timing.hoveredChangedAt, HOVER_RAMP_MS)) {
    bursts.push(Object.freeze({
      id: `hover:${hovered.id}`,
      kind: 'hover',
      x: hovered.x,
      y: hovered.y,
      startedAt: frame.timing.hoveredChangedAt,
      duration: HOVER_RAMP_MS,
    }));
  }
  if (isActive(tick.now, frame.timing.snapshotChangedAt, SELECTION_BURST_MS)) {
    bursts.push(Object.freeze({
      id: `refresh:${frame.snapshotGeneration}`,
      kind: 'refresh',
      x: frame.width / 2,
      y: frame.height / 2,
      startedAt: frame.timing.snapshotChangedAt,
      duration: SELECTION_BURST_MS,
    }));
  }
  return Object.freeze(bursts);
}

export function capBursts(bursts: readonly EffectBurst[], quality: EffectsQualityTier): readonly EffectBurst[] {
  const kindRank: Readonly<Record<EffectBurst['kind'], number>> = Object.freeze({
    selection: 0,
    event: 1,
    hover: 2,
    refresh: 3,
  });
  return Object.freeze([...bursts]
    .sort((left, right) => kindRank[left.kind] - kindRank[right.kind]
      || right.startedAt - left.startedAt
      || left.id.localeCompare(right.id))
    .slice(0, EFFECT_LIMITS[quality].bursts));
}

export function crossfade(frame: EffectsFrameState, tick: EffectTick): Pick<EffectScene, 'outgoingOpacity' | 'incomingOpacity'> {
  const transition = frame.transition;
  if (frame.reducedMotion || transition === undefined || !transition.animated || transition.reducedMotion) {
    return Object.freeze({ outgoingOpacity: 0, incomingOpacity: 1 });
  }
  const elapsed = Math.max(0, tick.now - transition.startedAt);
  const progress = Math.min(1, elapsed / MODE_TRANSITION_MS);
  return Object.freeze({ outgoingOpacity: 1 - progress, incomingOpacity: progress });
}

export function ambientSpeed(
  frame: EffectsFrameState,
  quality: EffectsQualityTier,
  requested: number,
): number {
  if (frame.reducedMotion || (quality === 'balanced' && frame.cameraMoving)) return 0;
  return Math.min(MAX_AMBIENT_SPEED_CSS_PX_S, Math.max(0, requested));
}

export function activeUntil(bursts: readonly EffectBurst[]): number | undefined {
  return bursts.reduce<number | undefined>((latest, burst) => {
    const end = burst.startedAt + burst.duration;
    return latest === undefined || end > latest ? end : latest;
  }, undefined);
}

const profiles = Object.freeze({
  galaxy: GALAXY_EFFECT_PROFILE,
  blueprint: BLUEPRINT_EFFECT_PROFILE,
});

export const MODE_EFFECT_PROFILES: ModeEffectProfileRegistry = Object.freeze({
  get(mode: ProductLayoutName): ModeEffectProfile {
    return profiles[mode];
  },
});
