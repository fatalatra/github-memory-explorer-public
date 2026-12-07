import type {
  EffectsFrameState,
  EffectsQualityTier,
  EffectField,
  EffectScene,
  EffectStream,
  EffectTick,
} from '../effects-types';
import {
  EFFECT_LIMITS,
  MODE_TRANSITION_MS,
  SELECTION_BURST_MS,
  activeUntil,
  ambientSpeed,
  capBursts,
  crossfade,
  interactionBursts,
  isActive,
  nodeById,
  selectEligibleStreams,
  stableHash,
  type ModeEffectProfile,
} from '../mode-effect-profile';

export const BLUEPRINT_EFFECT_PROFILE: ModeEffectProfile = Object.freeze({
  mode: 'blueprint',
  buildScene(frame: EffectsFrameState, tick: EffectTick, quality: EffectsQualityTier): EffectScene {
    const limits = EFFECT_LIMITS[quality];
    const emphasized = [nodeById(frame, frame.selectedEntityId), nodeById(frame, frame.hoveredEntityId)]
      .filter((node): node is NonNullable<typeof node> => node !== undefined);
    const fields: readonly EffectField[] = Object.freeze(emphasized
      .sort((left, right) => left.id.localeCompare(right.id))
      .slice(0, limits.fields)
      .map((node) => Object.freeze({
        id: `blueprint:emphasis:${node.id}`,
        x: node.x,
        y: node.y,
        radiusX: node.radius + 12,
        radiusY: node.radius + 12,
        color: node.color,
        strength: 0.7,
      })));
    const streams: readonly EffectStream[] = frame.reducedMotion ? Object.freeze([]) : Object.freeze(
      selectEligibleStreams(frame, quality).map((edge) => Object.freeze({
        edgeId: edge.id,
        sourceX: edge.sourceX,
        sourceY: edge.sourceY,
        targetX: edge.targetX,
        targetY: edge.targetY,
        speedMs: 900 + stableHash(edge.id) % 401,
        intensity: edge.priority === 1 ? 0.85 : edge.priority === 2 ? 0.65 : 0.4,
        orthogonal: true,
      })),
    );
    const bursts = frame.reducedMotion ? Object.freeze([]) : capBursts(interactionBursts(frame, tick), quality);
    const entryStartedAt = frame.transition?.startedAt;
    const scanStartedAt = [
      isActive(tick.now, entryStartedAt, MODE_TRANSITION_MS) ? entryStartedAt : undefined,
      isActive(tick.now, frame.timing.selectedChangedAt, SELECTION_BURST_MS) ? frame.timing.selectedChangedAt : undefined,
      isActive(tick.now, frame.timing.snapshotChangedAt, SELECTION_BURST_MS) ? frame.timing.snapshotChangedAt : undefined,
    ].filter((value): value is number => value !== undefined).sort((left, right) => right - left)[0];
    const sweep = frame.reducedMotion || scanStartedAt === undefined ? undefined : Object.freeze({
      axis: 'y' as const,
      position: Math.min(frame.height, frame.height * (tick.now - scanStartedAt) / SELECTION_BURST_MS),
      strength: 0.45,
    });
    return Object.freeze({
      fields,
      streams,
      bursts,
      ...crossfade(frame, tick),
      ambientSpriteCount: frame.reducedMotion ? 0 : limits.ambient,
      ambientSpeed: ambientSpeed(frame, quality, 1.5),
      parallaxPixels: frame.reducedMotion ? 0 : 1,
      ...(sweep === undefined ? {} : { sweep }),
      continuous: !frame.reducedMotion,
      ...(activeUntil(bursts) === undefined ? {} : { activeUntil: activeUntil(bursts) }),
    });
  },
});
