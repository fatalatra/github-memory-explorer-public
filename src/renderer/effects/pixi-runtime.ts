import type { EffectsQualityTier, EffectBurst, EffectField, EffectScene, EffectStream, EffectTick } from './effects-types';
import { EFFECT_LIMITS, FILTER_DISSOLVE_MS } from './mode-effect-profile';
import { effectStreamPath, effectStreamPointAtProgress } from './effect-stream-path';
import type {
  PixiModuleLoader,
  PixiRuntimeFactory,
  PixiRuntimePort,
  PixiRenderedAlignment,
} from './pixi-runtime-port';

type PixiModule = typeof import('pixi.js');
type Graphics = InstanceType<PixiModule['Graphics']>;
type Sprite = InstanceType<PixiModule['Sprite']>;
type Particle = InstanceType<PixiModule['Particle']>;
type FieldDisplay = { readonly graphics: Graphics; retireAt?: number };
type StreamDisplay = { readonly line: Graphics; readonly packet: Sprite; retireAt?: number };
type BurstDisplay = { readonly graphics: Graphics; retireAt?: number };

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function crossfadeCaps(
  outgoingLength: number,
  incomingLength: number,
  cap: number,
  outgoingWeight: number,
  incomingWeight: number,
): readonly [number, number] {
  if (cap <= 0) return Object.freeze([0, 0]);
  if (outgoingLength === 0 || outgoingWeight <= 0) return Object.freeze([0, Math.min(cap, incomingLength)]);
  if (incomingLength === 0 || incomingWeight <= 0) return Object.freeze([Math.min(cap, outgoingLength), 0]);
  if (cap === 1) return incomingWeight >= outgoingWeight
    ? Object.freeze([0, 1])
    : Object.freeze([1, 0]);
  const ratio = incomingWeight / Math.max(Number.EPSILON, outgoingWeight + incomingWeight);
  const desiredIncoming = Math.max(1, Math.min(cap - 1, Math.round(cap * ratio)));
  let incomingCap = Math.min(incomingLength, desiredIncoming);
  let outgoingCap = Math.min(outgoingLength, cap - desiredIncoming);
  let remaining = cap - incomingCap - outgoingCap;
  const extraIncoming = Math.min(remaining, incomingLength - incomingCap);
  incomingCap += extraIncoming;
  remaining -= extraIncoming;
  outgoingCap += Math.min(remaining, outgoingLength - outgoingCap);
  return Object.freeze([outgoingCap, incomingCap]);
}

function requestedE2eFailure(): 'init' | 'render' | undefined {
  if (typeof location === 'undefined') return undefined;
  const value = new URLSearchParams(location.search).get('effectsFailure');
  return value === 'init' || value === 'render' ? value : undefined;
}

function distance(leftX: number, leftY: number, rightX: number, rightY: number): number {
  return Math.hypot(leftX - rightX, leftY - rightY);
}

function takeReusable<T extends { retireAt?: number }>(
  entries: Map<string, T>,
  now: number,
): [string, T] | undefined {
  return [...entries].find(([, value]) => value.retireAt !== undefined && value.retireAt <= now)
    ;
}

export async function createLoadedPixiRuntime(
  pixi: PixiModule,
  canvas: HTMLCanvasElement,
  options: { readonly width: number; readonly height: number; readonly resolution: number },
): Promise<PixiRuntimePort> {
  const injected = (pixi as unknown as { __testRuntime?: PixiRuntimePort }).__testRuntime;
  if (injected !== undefined) return injected;

  const renderer = await pixi.autoDetectRenderer({
    canvas,
    width: options.width,
    height: options.height,
    resolution: options.resolution,
    autoDensity: true,
    antialias: true,
    backgroundAlpha: 0,
    preference: 'webgl',
    powerPreference: 'high-performance',
  });
  const stage = new pixi.Container();
  const fieldContainer = new pixi.Container();
  const streamContainer = new pixi.Container();
  const ambientContainer = new pixi.ParticleContainer({
    texture: pixi.Texture.WHITE,
    dynamicProperties: { position: true, rotation: false, vertex: false, uvs: false, color: true },
  });
  const burstContainer = new pixi.Container();
  const sweep = new pixi.Graphics();
  stage.addChild(fieldContainer, streamContainer, ambientContainer, burstContainer, sweep);

  const fields = new Map<string, FieldDisplay>();
  const streams = new Map<string, StreamDisplay>();
  const bursts = new Map<string, BurstDisplay>();
  const ambientParticles: Particle[] = [];
  let activeAmbientCount = 0;
  let destroyed = false;
  let width = options.width;
  let height = options.height;
  let maxCoordinateDriftCssPx = 0;
  let renderedAlignment: PixiRenderedAlignment = Object.freeze({ streams: Object.freeze([]) });
  let activeOutgoingScene: EffectScene | undefined;

  const hideField = (display: FieldDisplay): void => { display.graphics.visible = false; };
  const hideStream = (display: StreamDisplay): void => {
    display.line.visible = false;
    display.packet.visible = false;
  };

  const rekeyOutgoing = <T>(entries: Map<string, T>, ids: readonly string[]): void => {
    for (const id of ids) {
      const display = entries.get(id);
      const outgoingId = `outgoing:${id}`;
      if (display === undefined || entries.has(outgoingId)) continue;
      entries.delete(id);
      entries.set(outgoingId, display);
    }
  };

  const makeCrossfadeRoom = <T>(
    entries: Map<string, T>,
    activeIds: ReadonlySet<string>,
    cap: number,
    dispose: (display: T) => void,
  ): void => {
    const missing = [...activeIds].filter((id) => !entries.has(id)).length;
    let removalCount = Math.max(0, entries.size + missing - cap);
    if (removalCount === 0) return;
    for (const [id, display] of entries) {
      if (removalCount === 0) break;
      if (activeIds.has(id)) continue;
      entries.delete(id);
      dispose(display);
      removalCount -= 1;
    }
  };

  const acquireField = (id: string, now: number, cap: number): FieldDisplay | undefined => {
    const found = fields.get(id);
    if (found !== undefined) return found;
    let display: FieldDisplay | undefined;
    if (fields.size >= cap) {
      const reusable = takeReusable(fields, now);
      if (reusable === undefined) return undefined;
      fields.delete(reusable[0]);
      display = reusable[1];
    }
    if (display === undefined) {
      display = { graphics: new pixi.Graphics() };
      fieldContainer.addChild(display.graphics);
    }
    fields.set(id, display);
    return display;
  };

  const acquireStream = (id: string, now: number, cap: number): StreamDisplay | undefined => {
    const found = streams.get(id);
    if (found !== undefined) return found;
    let display: StreamDisplay | undefined;
    if (streams.size >= cap) {
      const reusable = takeReusable(streams, now);
      if (reusable === undefined) return undefined;
      streams.delete(reusable[0]);
      display = reusable[1];
    }
    if (display === undefined) {
      display = { line: new pixi.Graphics(), packet: new pixi.Sprite(pixi.Texture.WHITE) };
      display.packet.anchor.set(0.5);
      display.packet.width = 4;
      display.packet.height = 4;
      streamContainer.addChild(display.line, display.packet);
    }
    streams.set(id, display);
    return display;
  };

  const acquireBurst = (id: string, now: number, cap: number): BurstDisplay | undefined => {
    const found = bursts.get(id);
    if (found !== undefined) return found;
    let display: BurstDisplay | undefined;
    if (bursts.size >= cap) {
      const reusable = takeReusable(bursts, now);
      if (reusable === undefined) return undefined;
      bursts.delete(reusable[0]);
      display = reusable[1];
    }
    if (display === undefined) {
      display = { graphics: new pixi.Graphics() };
      burstContainer.addChild(display.graphics);
    }
    bursts.set(id, display);
    return display;
  };

  const updateFields = (incoming: readonly EffectField[], tick: EffectTick, cap: number): void => {
    const ordered = [...incoming].sort((left, right) => left.id.localeCompare(right.id)).slice(0, cap);
    const activeIds = new Set(ordered.map((field) => field.id));
    for (const [id, display] of fields) {
      if (!activeIds.has(id) && display.retireAt === undefined) display.retireAt = tick.now + FILTER_DISSOLVE_MS;
    }
    for (const field of ordered) {
      const display = acquireField(field.id, tick.now, cap);
      if (display === undefined) continue;
      display.retireAt = undefined;
      display.graphics.visible = true;
      display.graphics.alpha = Math.max(0, Math.min(1, field.strength));
      display.graphics.position.set(field.x, field.y);
      display.graphics.clear().ellipse(0, 0, field.radiusX, field.radiusY).stroke({ color: field.color, width: 1.2 });
      maxCoordinateDriftCssPx = Math.max(maxCoordinateDriftCssPx, distance(field.x, field.y, display.graphics.x, display.graphics.y));
    }
    for (const display of fields.values()) {
      if (display.retireAt === undefined) continue;
      display.graphics.alpha = Math.max(0, (display.retireAt - tick.now) / FILTER_DISSOLVE_MS);
      if (tick.now >= display.retireAt) hideField(display);
    }
    while (fields.size > cap) {
      const removable = [...fields].reverse().find(([id]) => !activeIds.has(id)) ?? [...fields].at(-1);
      if (removable === undefined) break;
      fields.delete(removable[0]);
      removable[1].graphics.destroy();
    }
  };

  const updateStreams = (incoming: readonly EffectStream[], tick: EffectTick, cap: number): void => {
    const ordered = [...incoming].sort((left, right) => left.edgeId.localeCompare(right.edgeId)).slice(0, cap);
    const activeIds = new Set(ordered.map((stream) => stream.edgeId));
    for (const [id, display] of streams) {
      if (!activeIds.has(id) && display.retireAt === undefined) {
        display.retireAt = tick.now + FILTER_DISSOLVE_MS;
        display.packet.alpha = 0;
      }
    }
    for (const stream of ordered) {
      const display = acquireStream(stream.edgeId, tick.now, cap);
      if (display === undefined) continue;
      display.retireAt = undefined;
      display.line.visible = true;
      display.packet.visible = true;
      display.line.alpha = Math.max(0, Math.min(1, stream.intensity));
      display.line.position.set(stream.sourceX, stream.sourceY);
      const path = effectStreamPath(stream);
      display.line.clear().moveTo(0, 0);
      for (const point of path.slice(1)) {
        display.line.lineTo(point.x - stream.sourceX, point.y - stream.sourceY);
      }
      display.line.stroke({ color: 0xffffff, alpha: 0.42, width: 1 });
      const progress = (tick.now % Math.max(1, stream.speedMs)) / Math.max(1, stream.speedMs);
      const packet = effectStreamPointAtProgress(stream, progress);
      display.packet.position.set(packet.x, packet.y);
      display.packet.alpha = Math.max(0, Math.min(1, stream.intensity));
    }
    for (const display of streams.values()) {
      if (display.retireAt === undefined) continue;
      display.packet.alpha = 0;
      display.line.alpha = Math.max(0, (display.retireAt - tick.now) / FILTER_DISSOLVE_MS);
      if (tick.now >= display.retireAt) hideStream(display);
    }
    while (streams.size > cap) {
      const removable = [...streams].reverse().find(([id]) => !activeIds.has(id)) ?? [...streams].at(-1);
      if (removable === undefined) break;
      streams.delete(removable[0]);
      removable[1].line.destroy();
      removable[1].packet.destroy();
    }
  };

  const updateBursts = (incoming: readonly EffectBurst[], tick: EffectTick, cap: number): void => {
    const rank: Record<EffectBurst['kind'], number> = { selection: 0, event: 1, hover: 2, refresh: 3 };
    const ordered = [...incoming].sort((left, right) => rank[left.kind] - rank[right.kind]
      || right.startedAt - left.startedAt || left.id.localeCompare(right.id)).slice(0, cap);
    const active = new Set(ordered.map((burst) => burst.id));
    for (const [id, display] of bursts) if (!active.has(id)) display.retireAt = tick.now;
    for (const burst of ordered) {
      const display = acquireBurst(burst.id, tick.now, cap);
      if (display === undefined) continue;
      const progress = Math.max(0, Math.min(1, (tick.now - burst.startedAt) / Math.max(1, burst.duration)));
      display.retireAt = undefined;
      display.graphics.visible = progress < 1;
      display.graphics.alpha = (1 - progress) * clamp01(burst.opacity ?? 1);
      display.graphics.position.set(burst.x, burst.y);
      display.graphics.clear().circle(0, 0, 8 + progress * 32).stroke({ color: 0xc9a06a, width: 2 });
      maxCoordinateDriftCssPx = Math.max(maxCoordinateDriftCssPx, distance(burst.x, burst.y, display.graphics.x, display.graphics.y));
    }
    for (const display of bursts.values()) if (display.retireAt !== undefined) display.graphics.visible = false;
    while (bursts.size > cap) {
      const removable = [...bursts].reverse().find(([id]) => !active.has(id)) ?? [...bursts].at(-1);
      if (removable === undefined) break;
      bursts.delete(removable[0]);
      removable[1].graphics.destroy();
    }
  };

  const updateAmbient = (scene: EffectScene, tick: EffectTick, cap: number): void => {
    const ambientCount = Math.min(cap, Math.max(0, scene.ambientSpriteCount));
    activeAmbientCount = ambientCount;
    while (ambientParticles.length < ambientCount) {
      const particle = new pixi.Particle(pixi.Texture.WHITE);
      particle.scaleX = 1.5;
      particle.scaleY = 1.5;
      ambientParticles.push(particle);
      ambientContainer.addParticle(particle);
    }
    const parallaxLimit = Math.max(0, scene.parallaxPixels);
    ambientContainer.x = Math.max(-parallaxLimit, Math.min(parallaxLimit, scene.parallaxOffset?.x ?? 0));
    ambientContainer.y = Math.max(-parallaxLimit, Math.min(parallaxLimit, scene.parallaxOffset?.y ?? 0));
    ambientParticles.forEach((particle, index) => {
      particle.alpha = index < ambientCount ? 0.16 : 0;
      if (index < ambientCount) {
        particle.x = ((index * 83) + tick.now * scene.ambientSpeed * 0.001) % Math.max(1, width);
        particle.y = (index * 47) % Math.max(1, height);
      }
    });
  };

  return {
    resize(nextWidth, nextHeight, resolution): void {
      if (destroyed) return;
      width = nextWidth;
      height = nextHeight;
      renderer.resolution = resolution;
      renderer.resize(nextWidth, nextHeight);
    },
    render(scene, tick, quality, outgoingScene): void {
      if (destroyed) return;
      const limits = EFFECT_LIMITS[quality];
      const finishingCrossfade = outgoingScene === undefined && activeOutgoingScene !== undefined;
      if (outgoingScene !== undefined && outgoingScene !== activeOutgoingScene) {
        rekeyOutgoing(fields, outgoingScene.fields.map(({ id }) => id));
        rekeyOutgoing(streams, outgoingScene.streams.map(({ edgeId }) => edgeId));
        rekeyOutgoing(bursts, outgoingScene.bursts.map(({ id }) => id));
      }
      activeOutgoingScene = outgoingScene;
      const outgoingWeight = outgoingScene === undefined ? 0 : clamp01(scene.outgoingOpacity);
      const incomingWeight = outgoingScene === undefined ? 1 : clamp01(scene.incomingOpacity);
      const [outgoingFieldCap, incomingFieldCap] = crossfadeCaps(
        outgoingScene?.fields.length ?? 0,
        scene.fields.length,
        limits.fields,
        outgoingWeight,
        incomingWeight,
      );
      const [outgoingStreamCap, incomingStreamCap] = crossfadeCaps(
        outgoingScene?.streams.length ?? 0,
        scene.streams.length,
        limits.streams,
        outgoingWeight,
        incomingWeight,
      );
      const [outgoingBurstCap, incomingBurstCap] = crossfadeCaps(
        outgoingScene?.bursts.length ?? 0,
        scene.bursts.length,
        limits.bursts,
        outgoingWeight,
        incomingWeight,
      );
      const renderFields: readonly EffectField[] = Object.freeze([
        ...(outgoingScene === undefined ? [] : [...outgoingScene.fields]
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, outgoingFieldCap)
          .map((field) => Object.freeze({
            ...field,
            id: `outgoing:${field.id}`,
            strength: field.strength * outgoingWeight,
          }))),
        ...[...scene.fields]
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, incomingFieldCap)
          .map((field) => Object.freeze({ ...field, strength: field.strength * incomingWeight })),
      ]);
      const renderStreams: readonly EffectStream[] = Object.freeze([
        ...(outgoingScene === undefined ? [] : [...outgoingScene.streams]
          .sort((left, right) => left.edgeId.localeCompare(right.edgeId))
          .slice(0, outgoingStreamCap)
          .map((stream) => Object.freeze({
            ...stream,
            edgeId: `outgoing:${stream.edgeId}`,
            intensity: stream.intensity * outgoingWeight,
          }))),
        ...[...scene.streams]
          .sort((left, right) => left.edgeId.localeCompare(right.edgeId))
          .slice(0, incomingStreamCap)
          .map((stream) => Object.freeze({ ...stream, intensity: stream.intensity * incomingWeight })),
      ]);
      const burstRank: Readonly<Record<EffectBurst['kind'], number>> = Object.freeze({
        selection: 0,
        event: 1,
        hover: 2,
        refresh: 3,
      });
      const orderBursts = (values: readonly EffectBurst[]): EffectBurst[] => [...values]
        .sort((left, right) => burstRank[left.kind] - burstRank[right.kind]
          || right.startedAt - left.startedAt
          || left.id.localeCompare(right.id));
      const renderBursts: readonly EffectBurst[] = Object.freeze([
        ...(outgoingScene === undefined ? [] : orderBursts(outgoingScene.bursts)
          .slice(0, outgoingBurstCap)
          .map((burst) => Object.freeze({
            ...burst,
            id: `outgoing:${burst.id}`,
            opacity: outgoingWeight,
          }))),
        ...orderBursts(scene.bursts)
          .slice(0, incomingBurstCap)
          .map((burst) => Object.freeze({ ...burst, opacity: incomingWeight })),
      ]);
      const crossfadeAllocation = outgoingScene !== undefined || finishingCrossfade;
      if (crossfadeAllocation) {
        makeCrossfadeRoom(fields, new Set(renderFields.map(({ id }) => id)), limits.fields, ({ graphics }) => graphics.destroy());
        makeCrossfadeRoom(streams, new Set(renderStreams.map(({ edgeId }) => edgeId)), limits.streams, ({ line, packet }) => {
          line.destroy();
          packet.destroy();
        });
        makeCrossfadeRoom(bursts, new Set(renderBursts.map(({ id }) => id)), limits.bursts, ({ graphics }) => graphics.destroy());
      }
      const outgoingAmbient = outgoingScene?.ambientSpriteCount ?? 0;
      const outgoingParallax = outgoingScene?.parallaxOffset ?? { x: 0, y: 0 };
      const renderAmbientScene: EffectScene = Object.freeze({
        ...scene,
        ambientSpriteCount: Math.round(outgoingAmbient * outgoingWeight + scene.ambientSpriteCount * incomingWeight),
        ambientSpeed: (outgoingScene?.ambientSpeed ?? 0) * outgoingWeight + scene.ambientSpeed * incomingWeight,
        parallaxPixels: (outgoingScene?.parallaxPixels ?? 0) * outgoingWeight + scene.parallaxPixels * incomingWeight,
        parallaxOffset: Object.freeze({
          x: outgoingParallax.x * outgoingWeight + (scene.parallaxOffset?.x ?? 0) * incomingWeight,
          y: outgoingParallax.y * outgoingWeight + (scene.parallaxOffset?.y ?? 0) * incomingWeight,
        }),
      });
      maxCoordinateDriftCssPx = 0;
      fieldContainer.alpha = 1;
      streamContainer.alpha = 1;
      burstContainer.alpha = 1;
      updateFields(renderFields, tick, limits.fields);
      updateStreams(renderStreams, tick, limits.streams);
      updateBursts(renderBursts, tick, limits.bursts);
      updateAmbient(renderAmbientScene, tick, limits.ambient);
      sweep.clear();
      const sweepScene = outgoingScene !== undefined && outgoingWeight > incomingWeight ? outgoingScene : scene;
      const sweepWeight = sweepScene === outgoingScene ? outgoingWeight : incomingWeight;
      if (sweepScene.sweep !== undefined && sweepWeight > 0) {
        if (sweepScene.sweep.axis === 'x') sweep.rect(sweepScene.sweep.position - 16, 0, 32, height);
        else sweep.rect(0, sweepScene.sweep.position - 16, width, 32);
        sweep.fill({ color: 0xffffff, alpha: Math.max(0, Math.min(0.18, sweepScene.sweep.strength * sweepWeight)) });
      }
      renderer.render({ container: stage });
      const orderedStreams = [...scene.streams]
        .sort((left, right) => left.edgeId.localeCompare(right.edgeId))
        .slice(0, limits.streams);
      const measuredStreams = orderedStreams.flatMap((stream) => {
        const display = streams.get(stream.edgeId);
        if (display === undefined) return [];
        const source = display.line.toGlobal({ x: 0, y: 0 });
        const target = display.line.toGlobal({
          x: stream.targetX - stream.sourceX,
          y: stream.targetY - stream.sourceY,
        });
        const packet = display.packet.toGlobal({ x: 0, y: 0 });
        return [{
          source: Object.freeze({ x: source.x, y: source.y }),
          target: Object.freeze({ x: target.x, y: target.y }),
          packet: Object.freeze({ x: packet.x, y: packet.y }),
        }];
      });
      const measuredFields = [...scene.fields]
        .sort((left, right) => left.id.localeCompare(right.id))
        .slice(0, limits.fields)
        .flatMap((field) => {
          const display = fields.get(field.id);
          if (display === undefined) return [];
          const point = display.graphics.toGlobal({ x: 0, y: 0 });
          return [Object.freeze({
            x: point.x,
            y: point.y,
            alpha: display.graphics.alpha,
            visible: display.graphics.visible,
          })];
        });
      renderedAlignment = Object.freeze({
        fields: Object.freeze(measuredFields),
        streams: Object.freeze(measuredStreams),
      });
      for (const [index, stream] of orderedStreams.entries()) {
        const measured = measuredStreams[index];
        if (measured === undefined) continue;
        const progress = (tick.now % Math.max(1, stream.speedMs)) / Math.max(1, stream.speedMs);
        const expectedPacket = effectStreamPointAtProgress(stream, progress);
        maxCoordinateDriftCssPx = Math.max(
          maxCoordinateDriftCssPx,
          distance(stream.sourceX, stream.sourceY, measured.source.x, measured.source.y),
          distance(stream.targetX, stream.targetY, measured.target.x, measured.target.y),
          distance(expectedPacket.x, expectedPacket.y, measured.packet.x, measured.packet.y),
        );
      }
    },
    getDiagnostics: () => ({
      poolCounts: { fields: fields.size, streams: streams.size, ambient: activeAmbientCount, bursts: bursts.size },
      maxCoordinateDriftCssPx,
    }),
    getE2eRenderedAlignment: () => renderedAlignment,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      fields.clear(); streams.clear(); bursts.clear(); ambientParticles.length = 0; activeAmbientCount = 0;
      activeOutgoingScene = undefined;
      renderedAlignment = Object.freeze({ streams: Object.freeze([]) });
      stage.destroy({ children: true });
      renderer.destroy();
    },
  };
}

export function createPixiRuntimeFactory(
  loadModule: PixiModuleLoader = async () => {
    // @ts-expect-error Pixi exports this side-effect entry without a types condition.
    await import('pixi.js/unsafe-eval');
    return import('pixi.js');
  },
): PixiRuntimeFactory {
  let initializationFailureConsumed = false;
  let renderFailureConsumed = false;
  return {
    async create(canvas, options) {
      const failure = requestedE2eFailure();
      if (failure === 'init' && !initializationFailureConsumed) {
        initializationFailureConsumed = true;
        throw new Error('E2E Pixi initialization failure');
      }
      const pixi = await loadModule();
      const runtime = await createLoadedPixiRuntime(pixi, canvas, options);
      if (failure !== 'render' || renderFailureConsumed) return runtime;
      return {
        resize: (width, height, resolution) => runtime.resize(width, height, resolution),
        render(scene, tick, quality, outgoingScene) {
          if (!renderFailureConsumed) {
            renderFailureConsumed = true;
            throw new Error('E2E Pixi render failure');
          }
          runtime.render(scene, tick, quality, outgoingScene);
        },
        getDiagnostics: () => runtime.getDiagnostics(),
        getE2eRenderedAlignment: () => runtime.getE2eRenderedAlignment?.() ?? { streams: [] },
        destroy: () => runtime.destroy(),
      };
    },
  };
}
