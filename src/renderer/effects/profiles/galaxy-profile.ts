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
  MAX_PARALLAX_CSS_PX,
  activeUntil,
  ambientSpeed,
  capBursts,
  crossfade,
  interactionBursts,
  selectEligibleStreams,
  stableHash,
  type ModeEffectProfile,
} from '../mode-effect-profile';

export const GALAXY_EFFECT_PROFILE: ModeEffectProfile = Object.freeze({
  mode: 'galaxy',
  buildScene(frame: EffectsFrameState, tick: EffectTick, quality: EffectsQualityTier): EffectScene {
    const limits = EFFECT_LIMITS[quality];
    const grouped = new Map<string, { x: number; y: number; count: number; color: string }>();
    for (const node of frame.nodes) {
      const id = node.domainId ?? node.id;
      const current = grouped.get(id) ?? { x: 0, y: 0, count: 0, color: node.color };
      current.x += node.x;
      current.y += node.y;
      current.count += 1;
      grouped.set(id, current);
    }
    const fields: readonly EffectField[] = Object.freeze([...grouped]
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, limits.fields)
      .map(([id, group]) => Object.freeze({
        id: `galaxy:domain:${id}`,
        x: group.x / group.count,
        y: group.y / group.count,
        radiusX: 48 + group.count * 8,
        radiusY: 36 + group.count * 6,
        color: group.color,
        strength: 0.35 + (stableHash(id) % 25) / 100,
      })));
    const streams: readonly EffectStream[] = frame.reducedMotion ? Object.freeze([]) : Object.freeze(
      selectEligibleStreams(frame, quality).map((edge) => Object.freeze({
        edgeId: edge.id,
        sourceX: edge.sourceX,
        sourceY: edge.sourceY,
        targetX: edge.targetX,
        targetY: edge.targetY,
        speedMs: 700 + stableHash(edge.id) % 701,
        intensity: edge.priority === 1 ? 1 : edge.priority === 2 ? 0.8 : 0.55,
        orthogonal: false,
      })),
    );
    const bursts = frame.reducedMotion ? Object.freeze([]) : capBursts(interactionBursts(frame, tick), quality);
    return Object.freeze({
      fields,
      streams,
      bursts,
      ...crossfade(frame, tick),
      ambientSpriteCount: frame.reducedMotion ? 0 : limits.ambient,
      ambientSpeed: ambientSpeed(frame, quality, 6),
      parallaxPixels: frame.reducedMotion ? 0 : MAX_PARALLAX_CSS_PX,
      continuous: !frame.reducedMotion,
      ...(activeUntil(bursts) === undefined ? {} : { activeUntil: activeUntil(bursts) }),
    });
  },
});
