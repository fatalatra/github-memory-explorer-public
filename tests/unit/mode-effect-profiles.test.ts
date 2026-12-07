import { describe, expect, it } from 'vitest';
import type {
  EffectsFrameState,
  EffectBurst,
  EffectViewportEdge,
  EffectViewportNode,
} from '../../src/renderer/effects/effects-types';
import {
  EFFECT_LIMITS,
  FILTER_DISSOLVE_MS,
  HOVER_RAMP_MS,
  MODE_CROSSFADE_HALF_MS,
  MODE_EFFECT_PROFILES,
  MODE_TRANSITION_MS,
  SELECTION_BURST_MS,
  capBursts,
  selectEligibleStreams,
} from '../../src/renderer/effects/mode-effect-profile';
import { GALAXY_EFFECT_PROFILE } from '../../src/renderer/effects/profiles/galaxy-profile';
import { BLUEPRINT_EFFECT_PROFILE } from '../../src/renderer/effects/profiles/blueprint-profile';

const nodes: readonly EffectViewportNode[] = Object.freeze([
  Object.freeze({ id: 'selected', entityType: 'repository', x: 20, y: 30, radius: 8, color: '#f00', domainId: 'domain-a', temporalState: 'neutral' }),
  Object.freeze({ id: 'hovered', entityType: 'module', x: 80, y: 60, radius: 6, color: '#0f0', domainId: 'domain-a', temporalState: 'neutral' }),
  Object.freeze({ id: 'active', entityType: 'commit', x: 140, y: 90, radius: 5, color: '#00f', domainId: 'domain-b', temporalState: 'active' }),
  Object.freeze({ id: 'future', entityType: 'issue', x: 200, y: 120, radius: 5, color: '#ff0', domainId: 'domain-b', temporalState: 'future' }),
]);

function edge(id: string, priority: 1 | 2 | 3, confidence: 'confirmed' | 'inferred'): EffectViewportEdge {
  return Object.freeze({
    id,
    sourceId: priority === 1 ? 'selected' : priority === 2 ? 'hovered' : 'active',
    targetId: 'future',
    relationshipType: priority === 3 ? 'activityOf' : 'dependsOn',
    confidence,
    sourceX: priority * 10,
    sourceY: priority * 20,
    targetX: 200,
    targetY: 120,
    priority,
  });
}

function frame(overrides: Partial<EffectsFrameState> = {}): EffectsFrameState {
  return Object.freeze({
    snapshotGeneration: 1,
    viewGeneration: 2,
    interactionRevision: 3,
    mode: 'galaxy',
    reducedMotion: false,
    width: 300,
    height: 180,
    pixelRatio: 1.25,
    cameraMoving: false,
    nodes,
    edges: Object.freeze([
      edge('z-inferred-selected', 1, 'inferred'),
      edge('z-confirmed-hover', 2, 'confirmed'),
      edge('b-confirmed-selected', 1, 'confirmed'),
      edge('a-confirmed-selected', 1, 'confirmed'),
      edge('a-inferred-activity', 3, 'inferred'),
      edge('b-confirmed-activity', 3, 'confirmed'),
    ]),
    selectedEntityId: 'selected',
    hoveredEntityId: 'hovered',
    neighborIds: new Set(['selected', 'hovered']),
    prioritizedEdgeIds: Object.freeze([]),
    temporal: Object.freeze({
      playhead: '2026-07-12T00:00:00.000Z',
      isPlaying: true,
      playbackRate: 1,
      activeEntityIds: Object.freeze(['active']),
      futureEntityIds: Object.freeze(['future']),
    }),
    timing: Object.freeze({
      snapshotChangedAt: 900,
      selectedChangedAt: 950,
      hoveredChangedAt: 980,
      activeEntityEnteredAt: Object.freeze({ active: 925 }),
    }),
    ...overrides,
  });
}

const tick = Object.freeze({ now: 1_000, delta: 16, elapsed: 100 });

describe('mode effect profiles', () => {
  it('publishes the frozen limits and timing contract', () => {
    // Limits intentionally cut in 71c26ef ("tame Orbit/System load" — Win11 responsiveness);
    // that commit updated sibling suites but missed this one. Values below match src/renderer/effects/mode-effect-profile.ts.
    expect(EFFECT_LIMITS).toEqual({
      ultra: { ambient: 80, streams: 8, fields: 4, bursts: 16, dpr: 1 },
      balanced: { ambient: 24, streams: 4, fields: 2, bursts: 8, dpr: 1 },
    });
    expect({ SELECTION_BURST_MS, HOVER_RAMP_MS, FILTER_DISSOLVE_MS, MODE_TRANSITION_MS, MODE_CROSSFADE_HALF_MS })
      .toEqual({ SELECTION_BURST_MS: 480, HOVER_RAMP_MS: 120, FILTER_DISSOLVE_MS: 180, MODE_TRANSITION_MS: 260, MODE_CROSSFADE_HALF_MS: 130 });
    expect(Object.isFrozen(EFFECT_LIMITS)).toBe(true);
    expect(MODE_EFFECT_PROFILES.get('galaxy')).toBe(GALAXY_EFFECT_PROFILE);
    expect(MODE_EFFECT_PROFILES.get('blueprint')).toBe(BLUEPRINT_EFFECT_PROFILE);
  });

  it('sorts streams by priority, confidence, and id before applying tier caps', () => {
    const many = Array.from({ length: 40 }, (_, index) => edge(`bulk-${String(index).padStart(2, '0')}`, 3, 'confirmed'));
    const candidate = frame({ edges: Object.freeze([...frame().edges, ...many]) });
    expect(selectEligibleStreams(frame(), 'ultra').map(({ id }) => id)).toEqual([
      'a-confirmed-selected', 'b-confirmed-selected', 'z-inferred-selected',
      'z-confirmed-hover', 'b-confirmed-activity', 'a-inferred-activity',
    ]);
    // Tier caps are the post-71c26ef budget: ultra=8 streams, balanced=4.
    expect(selectEligibleStreams(candidate, 'ultra')).toHaveLength(8);
    expect(selectEligibleStreams(candidate, 'balanced')).toHaveLength(4);
  });

  it('encodes distinct Orbit Map and System Map grammars deterministically', () => {
    const galaxy = GALAXY_EFFECT_PROFILE.buildScene(frame(), tick, 'ultra');
    const blueprint = BLUEPRINT_EFFECT_PROFILE.buildScene(frame({ mode: 'blueprint' }), tick, 'ultra');

    expect(galaxy.fields.map(({ id }) => id)).toEqual(['galaxy:domain:domain-a', 'galaxy:domain:domain-b']);
    expect(galaxy.ambientSpriteCount).toBeGreaterThan(0);
    expect(galaxy.streams.every(({ orthogonal }) => !orthogonal)).toBe(true);
    expect(blueprint.streams.every(({ orthogonal }) => orthogonal)).toBe(true);
    expect(blueprint.sweep?.axis).toBe('y');
    expect(GALAXY_EFFECT_PROFILE.buildScene(frame(), tick, 'ultra')).toEqual(galaxy);
  });

  it('uses bridge timestamps for exact selection, hover, and refresh phases', () => {
    const first = GALAXY_EFFECT_PROFILE.buildScene(frame(), tick, 'ultra');
    const duplicateHover = GALAXY_EFFECT_PROFILE.buildScene(frame({ interactionRevision: 99 }), tick, 'ultra');
    expect(first.bursts.find(({ kind }) => kind === 'selection')).toMatchObject({ startedAt: 950, duration: SELECTION_BURST_MS });
    expect(first.bursts.find(({ kind }) => kind === 'hover')).toMatchObject({ startedAt: 980, duration: HOVER_RAMP_MS });
    expect(duplicateHover.bursts.find(({ kind }) => kind === 'hover')).toEqual(first.bursts.find(({ kind }) => kind === 'hover'));
  });

  it('caps generated fields after stable construction', () => {
    const crowdedNodes = Array.from({ length: 80 }, (_, index) => Object.freeze({
      id: `node-${String(index).padStart(2, '0')}`,
      entityType: 'commit' as const,
      x: index,
      y: index + 1,
      radius: 4,
      color: '#abc',
      domainId: `domain-${String(index).padStart(2, '0')}`,
      temporalState: 'active' as const,
    }));
    const crowded = frame({
      mode: 'galaxy',
      nodes: Object.freeze(crowdedNodes),
      temporal: Object.freeze({ isPlaying: true, playbackRate: 1, activeEntityIds: Object.freeze(crowdedNodes.map(({ id }) => id)), futureEntityIds: Object.freeze([]) }),
      timing: Object.freeze({ snapshotChangedAt: 900, activeEntityEnteredAt: Object.freeze(Object.fromEntries(crowdedNodes.map(({ id }, index) => [id, 900 + index]))) }),
    });
    // Field caps after 71c26ef: ultra=4, balanced=2.
    expect(GALAXY_EFFECT_PROFILE.buildScene(crowded, tick, 'ultra').fields).toHaveLength(4);
    expect(GALAXY_EFFECT_PROFILE.buildScene(crowded, tick, 'balanced').fields).toHaveLength(2);
  });

  it('caps bursts by kind, newest timestamp, and stable id so selection cannot be crowded out', () => {
    const bursts: EffectBurst[] = Array.from({ length: 24 }, (_, index) => Object.freeze({
      id: `event:${String(index).padStart(2, '0')}`,
      kind: 'event' as const,
      x: 0,
      y: 0,
      startedAt: 100 + index,
      duration: 480,
    }));
    bursts.push(
      Object.freeze({ id: 'refresh:newest', kind: 'refresh', x: 0, y: 0, startedAt: 999, duration: 480 }),
      Object.freeze({ id: 'hover:newest', kind: 'hover', x: 0, y: 0, startedAt: 998, duration: 120 }),
      Object.freeze({ id: 'selection:old', kind: 'selection', x: 0, y: 0, startedAt: 1, duration: 480 }),
      Object.freeze({ id: 'selection:new', kind: 'selection', x: 0, y: 0, startedAt: 2, duration: 480 }),
    );

    // Balanced burst cap is 8 after 71c26ef; kind/newest/id ordering contract is unchanged,
    // so selections still lead and refresh/hover are the first crowded out.
    const capped = capBursts(bursts, 'balanced');
    expect(capped).toHaveLength(8);
    expect(capped.slice(0, 4).map(({ id }) => id)).toEqual([
      'selection:new', 'selection:old', 'event:23', 'event:22',
    ]);
    expect(capped.some(({ id }) => id === 'refresh:newest')).toBe(false);
  });

  it('computes exact crossfade boundaries and bypasses animation when reduced', () => {
    const transition = { layout: 'galaxy' as const, generation: 4, reducedMotion: false, animated: true, startedAt: 1_000 };
    const at = (now: number) => GALAXY_EFFECT_PROFILE.buildScene(frame({ transition }), { now, delta: 0, elapsed: 0 }, 'ultra');
    expect(at(1_000)).toMatchObject({ outgoingOpacity: 1, incomingOpacity: 0 });
    expect(at(1_130)).toMatchObject({ outgoingOpacity: 0.5, incomingOpacity: 0.5 });
    expect(at(1_260)).toMatchObject({ outgoingOpacity: 0, incomingOpacity: 1 });
    expect(GALAXY_EFFECT_PROFILE.buildScene(frame({ reducedMotion: true, transition: { ...transition, reducedMotion: true } }), tick, 'ultra'))
      .toMatchObject({ outgoingOpacity: 0, incomingOpacity: 1 });
    expect(GALAXY_EFFECT_PROFILE.buildScene(frame({ transition: undefined }), tick, 'ultra'))
      .toMatchObject({ outgoingOpacity: 0, incomingOpacity: 1 });
  });

  it('reduces all profiles to static fields/rings/emphasis and pauses balanced ambience during camera motion', () => {
    for (const profile of [GALAXY_EFFECT_PROFILE, BLUEPRINT_EFFECT_PROFILE]) {
      const scene = profile.buildScene(frame({ mode: profile.mode, reducedMotion: true }), tick, 'ultra');
      expect(scene).toMatchObject({ continuous: false, ambientSpriteCount: 0, ambientSpeed: 0, parallaxPixels: 0 });
      expect(scene.streams).toEqual([]);
      expect(scene.bursts).toEqual([]);
      expect(scene.sweep).toBeUndefined();
    }
    expect(GALAXY_EFFECT_PROFILE.buildScene(frame({ cameraMoving: true }), tick, 'balanced').ambientSpeed).toBe(0);
  });

  it('only shows Blueprint entry, selection, or refresh scans while active', () => {
    const profileFrame = frame({ mode: 'blueprint' });
    expect(BLUEPRINT_EFFECT_PROFILE.buildScene(profileFrame, tick, 'ultra').sweep?.axis).toBe('y');
    expect(BLUEPRINT_EFFECT_PROFILE.buildScene(frame({
      mode: 'blueprint',
      selectedEntityId: undefined,
      timing: Object.freeze({ snapshotChangedAt: 0, activeEntityEnteredAt: Object.freeze({}) }),
      transition: undefined,
    }), tick, 'ultra').sweep).toBeUndefined();
  });

});
