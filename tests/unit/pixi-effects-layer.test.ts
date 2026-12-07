import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EffectsFrameState, EffectScene, EffectTick } from '../../src/renderer/effects/effects-types';
import { createPixiEffectsLayer } from '../../src/renderer/effects/pixi-effects-layer';
import { createLoadedPixiRuntime, createPixiRuntimeFactory } from '../../src/renderer/effects/pixi-runtime';
import { EFFECT_LIMITS } from '../../src/renderer/effects/mode-effect-profile';
import { createCanvasHaloLayer } from '../../src/renderer/effects/static-halo-fallback';
import type {
  EffectsLayerHostPort,
  PixiRuntimeFactory,
  PixiRuntimePort,
} from '../../src/renderer/effects/pixi-runtime-port';

const defaultLoaderOrder = vi.hoisted((): string[] => []);
vi.mock('pixi.js/unsafe-eval', () => {
  defaultLoaderOrder.push('pixi.js/unsafe-eval');
  return {};
});
vi.mock('pixi.js', () => {
  defaultLoaderOrder.push('pixi.js');
  return {
    __testRuntime: {
      resize() {}, render() {}, destroy() {},
      getDiagnostics: () => ({ poolCounts: { fields: 0, streams: 0, ambient: 0, bursts: 0 }, maxCoordinateDriftCssPx: 0 }),
    },
  };
});

const tick: EffectTick = { now: 1_000, delta: 16, elapsed: 16 };
const scene: EffectScene = {
  fields: [], streams: [], bursts: [], outgoingOpacity: 0, incomingOpacity: 1,
  ambientSpriteCount: 0, ambientSpeed: 0, parallaxPixels: 0, continuous: false,
};

function frame(revision = 1): EffectsFrameState {
  return {
    snapshotGeneration: revision, viewGeneration: revision, interactionRevision: revision,
    mode: 'galaxy', reducedMotion: false, width: 640, height: 360, pixelRatio: 2,
    cameraMoving: false, nodes: [], edges: [], neighborIds: new Set(), prioritizedEdgeIds: [],
    temporal: { isPlaying: false, playbackRate: 1, activeEntityIds: [], futureEntityIds: [] },
    timing: { snapshotChangedAt: 0, activeEntityEnteredAt: {} },
  };
}

function frameWith(overrides: Partial<EffectsFrameState>): EffectsFrameState {
  return { ...frame(), ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fakeCanvas() {
  const listeners = new Map<string, Set<EventListener>>();
  const attributes = new Map<string, string>();
  const canvas = {
    style: {} as CSSStyleDeclaration,
    width: 0,
    height: 0,
    tabIndex: 0,
    isConnected: true,
    setAttribute: vi.fn((name: string, value: string) => attributes.set(name, value)),
    addEventListener: vi.fn((name: string, listener: EventListener) => {
      const set = listeners.get(name) ?? new Set<EventListener>(); set.add(listener); listeners.set(name, set);
    }),
    removeEventListener: vi.fn((name: string, listener: EventListener) => listeners.get(name)?.delete(listener)),
    dispatch(name: string, event: Event) { for (const listener of listeners.get(name) ?? []) listener(event); },
    attributes,
  };
  return canvas as unknown as HTMLCanvasElement & { dispatch(name: string, event: Event): void; attributes: Map<string, string> };
}

function fakeHost(canvas = fakeCanvas()) {
  const handlers = new Map<string, Set<() => void>>();
  const canvases = [canvas];
  let activeCanvas = canvas;
  const host = {
    createCanvas: vi.fn(() => {
      if (host.createCanvas.mock.calls.length === 1) return canvas;
      activeCanvas = fakeCanvas();
      canvases.push(activeCanvas);
      return activeCanvas;
    }),
    killLayer: vi.fn(() => { (activeCanvas as { isConnected: boolean }).isConnected = false; }),
    on: vi.fn((name: string, handler: () => void) => { const set = handlers.get(name) ?? new Set(); set.add(handler); handlers.set(name, set); }),
    off: vi.fn((name: string, handler: () => void) => handlers.get(name)?.delete(handler)),
    getDimensions: () => ({ width: 640, height: 360 }), getRenderParams: () => ({ pixelRatio: 2 }),
    graphToViewport: ({ x, y }: { x: number; y: number }) => ({ x, y }), scaleSize: (value: number) => value,
  } satisfies EffectsLayerHostPort;
  return { host, canvas, canvases, handlers };
}

function fakeRuntime(): PixiRuntimePort & { render: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> } {
  return {
    resize: vi.fn(), render: vi.fn(), destroy: vi.fn(),
    getDiagnostics: () => ({ poolCounts: { fields: 0, streams: 0, ambient: 0, bursts: 0 }, maxCoordinateDriftCssPx: 0 }),
  };
}

const profiles = { get: () => ({ mode: 'galaxy' as const, buildScene: () => scene }) };

afterEach(() => vi.useRealTimers());

describe('Pixi runtime boundary', () => {
  it('retains the previous mode scene for the full 260ms crossfade and releases it at completion', async () => {
    const runtime = fakeRuntime();
    const sceneFor = (mode: EffectsFrameState['mode'], outgoingOpacity: number, incomingOpacity: number): EffectScene => ({
      ...scene,
      fields: [{ id: mode, x: 0, y: 0, radiusX: 1, radiusY: 1, color: '#fff', strength: 1 }],
      outgoingOpacity,
      incomingOpacity,
    });
    const registry = {
      get: (mode: EffectsFrameState['mode']) => ({
        mode,
        buildScene: (_frame: EffectsFrameState, currentTick: EffectTick) => {
          const progress = Math.max(0, Math.min(1, (currentTick.now - 1_000) / 260));
          return sceneFor(mode, 1 - progress, progress);
        },
      }),
    };
    const layer = createPixiEffectsLayer({ runtimeFactory: { create: async () => runtime }, profiles: registry, isCurrent: () => true });
    await layer.mount(fakeHost().host);
    layer.updateFrameState(frameWith({ mode: 'galaxy' }));
    layer.renderFrame({ now: 900, delta: 0, elapsed: 0 });
    const previous = runtime.render.mock.calls[0][0];

    layer.updateFrameState(frameWith({
      mode: 'blueprint',
      transition: { layout: 'blueprint', generation: 2, reducedMotion: false, animated: true, startedAt: 1_000 },
    }));
    layer.renderFrame({ now: 1_130, delta: 16, elapsed: 230 });
    expect(runtime.render.mock.calls[1]).toEqual([
      expect.objectContaining({ outgoingOpacity: 0.5, incomingOpacity: 0.5 }),
      { now: 1_130, delta: 16, elapsed: 230 },
      'ultra',
      previous,
    ]);

    layer.renderFrame({ now: 1_260, delta: 16, elapsed: 360 });
    expect(runtime.render.mock.calls[2][3]).toBeUndefined();
  });

  it('derives a bounded ambient parallax offset from Sigma viewport motion without changing graph coordinates', async () => {
    const runtime = fakeRuntime();
    const parallaxScene = { ...scene, ambientSpriteCount: 1, parallaxPixels: 2 };
    const layer = createPixiEffectsLayer({
      runtimeFactory: { create: async () => runtime },
      profiles: { get: () => ({ mode: 'galaxy' as const, buildScene: () => parallaxScene }) },
      isCurrent: () => true,
    });
    await layer.mount(fakeHost().host);
    const node = { id: 'anchor', entityType: 'repository' as const, x: 10, y: 10, radius: 4, color: '#fff', temporalState: 'neutral' as const };
    layer.updateFrameState(frameWith({ nodes: [node], cameraMoving: false }));
    layer.renderFrame({ now: 1_000, delta: 0, elapsed: 0 });
    layer.updateFrameState(frameWith({ nodes: [{ ...node, x: 20, y: 5 }], cameraMoving: true }));
    layer.renderFrame({ now: 1_016, delta: 16, elapsed: 16 });

    expect(runtime.render.mock.calls[1][0]).toMatchObject({
      parallaxPixels: 2,
      parallaxOffset: { x: -2, y: 2 },
    });
    expect(runtime.render.mock.calls[1][0].fields).toEqual(parallaxScene.fields);
    expect(runtime.render.mock.calls[1][0].streams).toEqual(parallaxScene.streams);
  });

  it('loads the local unsafe-eval compatibility module before Pixi in the production default loader', async () => {
    defaultLoaderOrder.length = 0;
    await createPixiRuntimeFactory().create(fakeCanvas(), { width: 1, height: 1, resolution: 1 });
    expect(defaultLoaderOrder).toEqual(['pixi.js/unsafe-eval', 'pixi.js']);
    const source = readFileSync(resolve(process.cwd(), 'src/renderer/effects/pixi-runtime.ts'), 'utf8');
    expect(source).not.toMatch(/unsafe-inline|Content-Security-Policy|script-src[^;]*unsafe-eval|https?:\/\//u);
  });

  it('uses only the injected async loader and has no top-level runtime Pixi import', async () => {
    const runtime = fakeRuntime();
    const loader = vi.fn(async () => ({ __testRuntime: runtime }));
    const factory = createPixiRuntimeFactory(loader as never);
    await factory.create(fakeCanvas(), { width: 1, height: 1, resolution: 1 });
    expect(loader).toHaveBeenCalledOnce();
    const source = readFileSync(resolve(process.cwd(), 'src/renderer/effects/pixi-runtime.ts'), 'utf8');
    expect(source.split(/\r?\n/u).some((line) => /^import\s+(?!type\b).*from ["']pixi\.js["']/u.test(line))).toBe(false);
  });

  it('creates one inert canvas before edges and publishes ready only after a current first frame', async () => {
    const runtime = fakeRuntime();
    const target = fakeHost();
    const { host, canvas } = target;
    const statuses: string[] = [];
    const layer = createPixiEffectsLayer({ runtimeFactory: { create: async () => runtime }, profiles, isCurrent: (value) => value.snapshotGeneration === 1, onStatusChange: (value) => statuses.push(value) });
    await layer.mount(host);
    expect(host.createCanvas).toHaveBeenCalledWith('memory-pixi-effects', expect.objectContaining({ beforeLayer: 'edges' }));
    expect(canvas.style.pointerEvents).toBe('none');
    expect(canvas.attributes.get('aria-hidden')).toBe('true');
    expect(canvas.attributes.get('data-gme-effects-canvas')).toBe('true');
    expect(canvas.tabIndex).toBe(-1);
    expect(canvas.style.opacity).toBe('0');
    layer.updateFrameState(frame(2)); layer.renderFrame(tick);
    expect(layer.status).toBe('initializing');
    layer.updateFrameState(frame(1)); layer.renderFrame(tick);
    expect(layer.status).toBe('ready');
    expect(canvas.style.opacity).toBe('1');
    expect(statuses).toEqual(['initializing', 'ready']);
  });

  it('contains import rejection and destroys a runtime that initializes after destroy', async () => {
    const rejected = createPixiEffectsLayer({ runtimeFactory: { create: async () => { throw new Error('no webgl'); } }, profiles, isCurrent: () => true });
    await expect(rejected.mount(fakeHost().host)).resolves.toBeUndefined();
    expect(rejected.status).toBe('disabled');

    const pending = deferred<PixiRuntimePort>();
    const runtime = fakeRuntime();
    const target = fakeHost();
    const { host, canvas } = target;
    const late = createPixiEffectsLayer({ runtimeFactory: { create: () => pending.promise }, profiles, isCurrent: () => true });
    const mounting = late.mount(host); late.destroy(); pending.resolve(runtime); await mounting;
    expect(runtime.destroy).toHaveBeenCalledOnce();
    expect(canvas.style.opacity).not.toBe('1');
    expect(late.status).toBe('destroyed');
  });

  it('caps DPR by quality independently of Sigma DPR', async () => {
    const factory: PixiRuntimeFactory = { create: vi.fn(async () => fakeRuntime()) };
    const layer = createPixiEffectsLayer({ runtimeFactory: factory, profiles, isCurrent: () => true });
    await layer.mount(fakeHost().host);
    expect(factory.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ resolution: 1 }));
    layer.setQuality('balanced');
    expect((await (factory.create as ReturnType<typeof vi.fn>).mock.results[0].value).resize).toHaveBeenCalledWith(640, 360, 1);
  });

  it('handles only its canvas context loss, restores once, and disables after the three-second timeout', async () => {
    vi.useFakeTimers();
    const first = fakeRuntime(); const second = fakeRuntime();
    const factory = { create: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second) };
    const target = fakeHost();
    const { host, canvas } = target;
    const statuses: string[] = [];
    const layer = createPixiEffectsLayer({ runtimeFactory: factory, profiles, isCurrent: () => true, onStatusChange: (value) => statuses.push(value) });
    await layer.mount(host); layer.updateFrameState(frame()); layer.renderFrame(tick);
    const preventDefault = vi.fn();
    canvas.dispatch('webglcontextlost', { preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(layer.status).toBe('context-lost');
    canvas.dispatch('webglcontextrestored', {} as Event);
    await Promise.resolve();
    await Promise.resolve();
    expect(factory.create).toHaveBeenCalledTimes(2);
    expect(target.canvases).toHaveLength(2);
    expect(target.canvases[0]).not.toBe(target.canvases[1]);
    expect(target.canvases[0].isConnected).toBe(false);
    expect(target.canvases[1].isConnected).toBe(true);
    expect(target.canvases[1].attributes.get('data-gme-effects-generation')).toBe('2');
    expect(target.canvases[1].attributes.get('data-gme-effects-runtime-generation')).toBe('2');
    layer.renderFrame(tick);
    expect(layer.status).toBe('ready');
    target.canvases[1].dispatch('webglcontextrestored', {} as Event);
    expect(factory.create).toHaveBeenCalledTimes(2);
    expect(target.canvases).toHaveLength(2);
    expect(statuses.filter((value) => value === 'context-lost')).toHaveLength(1);

    const timed = createPixiEffectsLayer({ runtimeFactory: { create: async () => fakeRuntime() }, profiles, isCurrent: () => true });
    const other = fakeHost(); await timed.mount(other.host);
    other.canvas.dispatch('webglcontextlost', { preventDefault: vi.fn() } as unknown as Event);
    vi.advanceTimersByTime(3_000);
    expect(timed.status).toBe('disabled');
    expect(other.canvas.removeEventListener).toHaveBeenCalled();
  });

  it('disables once on render error and destroy is complete and idempotent', async () => {
    const runtime = fakeRuntime(); runtime.render.mockImplementation(() => { throw new Error('render'); });
    const { host, canvas } = fakeHost(); const statuses: string[] = [];
    const layer = createPixiEffectsLayer({ runtimeFactory: { create: async () => runtime }, profiles, isCurrent: () => true, onStatusChange: (value) => statuses.push(value) });
    await layer.mount(host); layer.updateFrameState(frame());
    expect(() => layer.renderFrame(tick)).not.toThrow();
    expect(layer.status).toBe('disabled');
    layer.renderFrame(tick);
    expect(statuses.filter((value) => value === 'disabled')).toHaveLength(1);
    layer.destroy(); layer.destroy();
    expect(host.killLayer).toHaveBeenCalledTimes(1);
    expect(runtime.destroy).toHaveBeenCalledOnce();
    expect(canvas.removeEventListener).toHaveBeenCalled();
    expect(layer.status).toBe('destroyed');
  });

  it('keeps the terminal timer armed while restoration is hung and destroys its late runtime', async () => {
    vi.useFakeTimers();
    const restored = deferred<PixiRuntimePort>();
    const first = fakeRuntime();
    const late = fakeRuntime();
    const factory = { create: vi.fn().mockResolvedValueOnce(first).mockImplementationOnce(() => restored.promise) };
    const target = fakeHost();
    const layer = createPixiEffectsLayer({ runtimeFactory: factory, profiles, isCurrent: () => true });
    await layer.mount(target.host);
    target.canvas.dispatch('webglcontextlost', { preventDefault: vi.fn() } as unknown as Event);
    target.canvas.dispatch('webglcontextrestored', {} as Event);
    vi.advanceTimersByTime(3_000);
    expect(layer.status).toBe('disabled');
    restored.resolve(late);
    await Promise.resolve(); await Promise.resolve();
    expect(late.destroy).toHaveBeenCalledOnce();
    target.canvas.dispatch('webglcontextrestored', {} as Event);
    expect(factory.create).toHaveBeenCalledTimes(2);
  });

  it('terminal disable invalidates an in-flight initial create and destroys its late result', async () => {
    vi.useFakeTimers();
    const pending = deferred<PixiRuntimePort>();
    const late = fakeRuntime();
    const target = fakeHost();
    const layer = createPixiEffectsLayer({ runtimeFactory: { create: () => pending.promise }, profiles, isCurrent: () => true });
    const mounting = layer.mount(target.host);
    target.canvas.dispatch('webglcontextlost', { preventDefault: vi.fn() } as unknown as Event);
    vi.advanceTimersByTime(3_000);
    expect(layer.status).toBe('disabled');
    pending.resolve(late);
    await mounting;
    expect(late.destroy).toHaveBeenCalledOnce();
    expect(layer.getDiagnostics().poolCounts).toEqual({ fields: 0, streams: 0, ambient: 0, bursts: 0 });
  });

  it('resume before a current first frame stays initializing and keeps the canvas hidden', async () => {
    const target = fakeHost();
    const layer = createPixiEffectsLayer({ runtimeFactory: { create: async () => fakeRuntime() }, profiles, isCurrent: () => true });
    await layer.mount(target.host);
    layer.pause();
    layer.resume();
    expect(layer.status).toBe('initializing');
    expect(target.canvas.style.opacity).toBe('0');
    layer.updateFrameState(frame());
    layer.renderFrame(tick);
    expect(layer.status).toBe('ready');
    expect(target.canvas.style.opacity).toBe('1');
  });
});

function fakePixiModule() {
  const graphics: FakeGraphics[] = [];
  const sprites: FakeSprite[] = [];
  const particles: FakeParticle[] = [];
  const containers: FakeContainer[] = [];
  class FakePoint {
    constructor(readonly owner: { x: number; y: number }) {}
    set(x: number, y = x) { this.owner.x = x; this.owner.y = y; }
  }
  class FakeContainer {
    children: unknown[] = []; alpha = 1; visible = true; x = 0; y = 0;
    constructor() { containers.push(this); }
    addChild(...values: unknown[]) { this.children.push(...values); return values[0]; }
    toGlobal(point: { x: number; y: number }) { return { x: this.x + point.x, y: this.y + point.y }; }
    destroy() { this.children = []; }
  }
  class FakeGraphics extends FakeContainer {
    position = new FakePoint(this);
    constructor() { super(); graphics.push(this); }
    clear() { return this; } ellipse() { return this; } stroke() { return this; }
    moveTo() { return this; } lineTo() { return this; } circle() { return this; }
    rect() { return this; } fill() { return this; }
  }
  class FakeSprite extends FakeContainer {
    position = new FakePoint(this); anchor = { set: vi.fn() }; width = 0; height = 0;
    constructor() { super(); sprites.push(this); }
  }
  class FakeParticle {
    x = 0; y = 0; alpha = 1; scaleX = 1; scaleY = 1;
    constructor() { particles.push(this); }
  }
  class FakeParticleContainer extends FakeContainer {
    particleChildren: FakeParticle[] = [];
    addParticle(value: FakeParticle) { this.particleChildren.push(value); }
    removeParticle(...values: FakeParticle[]) { this.particleChildren = this.particleChildren.filter((value) => !values.includes(value)); }
  }
  const renderer = { resolution: 1, resize: vi.fn(), render: vi.fn(), destroy: vi.fn() };
  return {
    module: {
      autoDetectRenderer: vi.fn(async () => renderer), Container: FakeContainer,
      Graphics: FakeGraphics, Sprite: FakeSprite, Particle: FakeParticle,
      ParticleContainer: FakeParticleContainer, Texture: { WHITE: {} },
    }, graphics, sprites, particles, containers, renderer,
  };
}

function populatedScene(counts: { fields: number; streams: number; ambient: number; bursts: number }): EffectScene {
  return {
    ...scene,
    fields: Array.from({ length: counts.fields }, (_, id) => ({ id: `f${id}`, x: id, y: id, radiusX: 5, radiusY: 5, color: '#fff', strength: 1 })),
    streams: Array.from({ length: counts.streams }, (_, id) => ({ edgeId: `s${id}`, sourceX: 0, sourceY: 0, targetX: 10, targetY: 10, speedMs: 100, intensity: 1, orthogonal: false })),
    ambientSpriteCount: counts.ambient,
    bursts: Array.from({ length: counts.bursts }, (_, id) => ({ id: `b${id}`, kind: 'event' as const, x: id, y: id, startedAt: 0, duration: 2_000 })),
  };
}

describe('loaded Pixi pools and fallback', () => {
  it('renders retained outgoing and incoming fields together at the crossfade midpoint', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    const outgoing: EffectScene = {
      ...scene,
      fields: [{ id: 'old', x: 10, y: 10, radiusX: 5, radiusY: 5, color: '#fff', strength: 1 }],
    };
    const incoming: EffectScene = {
      ...scene,
      fields: [{ id: 'new', x: 20, y: 20, radiusX: 5, radiusY: 5, color: '#fff', strength: 1 }],
      outgoingOpacity: 0.5,
      incomingOpacity: 0.5,
    };
    const render = runtime.render as unknown as (
      next: EffectScene,
      nextTick: EffectTick,
      quality: 'ultra',
      previous: EffectScene,
    ) => void;
    render(incoming, { now: 130, delta: 16, elapsed: 130 }, 'ultra', outgoing);

    expect(runtime.getDiagnostics().poolCounts.fields).toBe(2);
    expect(pixi.graphics.slice(1, 3).map(({ alpha }) => alpha)).toEqual([0.5, 0.5]);
  });

  it('routes Blueprint packets by Manhattan distance and keeps aligned orthogonal paths straight', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    const streams = [
      { edgeId: 'a-turn', sourceX: 0, sourceY: 0, targetX: 100, targetY: 20, speedMs: 1_000, intensity: 1, orthogonal: true },
      { edgeId: 'b-horizontal', sourceX: 0, sourceY: 0, targetX: 100, targetY: 0, speedMs: 1_000, intensity: 1, orthogonal: true },
      { edgeId: 'c-vertical', sourceX: 0, sourceY: 0, targetX: 0, targetY: 20, speedMs: 1_000, intensity: 1, orthogonal: true },
    ] as const;
    runtime.render({ ...scene, streams }, { now: 500, delta: 16, elapsed: 500 }, 'ultra');

    expect(runtime.getE2eRenderedAlignment?.().streams.map(({ packet }) => packet)).toEqual([
      { x: 60, y: 0 },
      { x: 50, y: 0 },
      { x: 0, y: 10 },
    ]);
  });

  it('consumes and clamps the requested ambient parallax offset without moving graph-bound containers', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    const parallaxScene = {
      ...scene,
      ambientSpriteCount: 1,
      parallaxPixels: 2,
      parallaxOffset: { x: 9, y: -4 },
    } as EffectScene;
    runtime.render(parallaxScene, { now: 0, delta: 0, elapsed: 0 }, 'ultra');

    expect(pixi.containers[3]).toMatchObject({ x: 2, y: -2 });
    expect(pixi.containers[1]).toMatchObject({ x: 0, y: 0 });
    expect(pixi.containers[2]).toMatchObject({ x: 0, y: 0 });
  });

  it('renders every replacement field immediately when the active tier has spare pool capacity', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    runtime.render(populatedScene({ fields: 2, streams: 0, ambient: 0, bursts: 0 }), { now: 0, delta: 0, elapsed: 0 }, 'ultra');
    const replacement = populatedScene({ fields: 2, streams: 0, ambient: 0, bursts: 0 });
    runtime.render({
      ...replacement,
      fields: replacement.fields.map((value, index) => ({ ...value, id: `replacement-f${index}`, x: 50 + index })),
    }, { now: 1, delta: 1, elapsed: 1 }, 'ultra');

    expect(runtime.getE2eRenderedAlignment?.()?.fields).toEqual([
      { x: 50, y: 0, alpha: 1, visible: true },
      { x: 51, y: 1, alpha: 1, visible: true },
    ]);
    expect(runtime.getDiagnostics().poolCounts.fields).toBe(4);
    expect(runtime.getDiagnostics().poolCounts.fields).toBeLessThanOrEqual(EFFECT_LIMITS.ultra.fields);
  });

  it('renders replacement streams and bursts immediately when the active tier has spare pool capacity', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    runtime.render(populatedScene({ fields: 0, streams: 2, ambient: 0, bursts: 2 }), { now: 0, delta: 0, elapsed: 0 }, 'ultra');
    const originalGraphics = pixi.graphics.length;
    const originalSprites = pixi.sprites.length;
    const replacement = populatedScene({ fields: 0, streams: 2, ambient: 0, bursts: 2 });
    runtime.render({
      ...replacement,
      streams: replacement.streams.map((value, index) => ({ ...value, edgeId: `replacement-s${index}` })),
      bursts: replacement.bursts.map((value, index) => ({ ...value, id: `replacement-b${index}` })),
    }, { now: 1, delta: 1, elapsed: 1 }, 'ultra');

    expect(runtime.getE2eRenderedAlignment?.()?.streams).toHaveLength(2);
    expect(pixi.sprites).toHaveLength(originalSprites + 2);
    expect(pixi.graphics).toHaveLength(originalGraphics + 4);
    expect(runtime.getDiagnostics().poolCounts.streams).toBe(4);
    expect(runtime.getDiagnostics().poolCounts.bursts).toBe(4);
    expect(runtime.getDiagnostics().poolCounts.streams).toBeLessThanOrEqual(EFFECT_LIMITS.ultra.streams);
    expect(runtime.getDiagnostics().poolCounts.bursts).toBeLessThanOrEqual(EFFECT_LIMITS.ultra.bursts);
  });

  it('does not reuse retiring displays early and keeps stream packets off for the full fade', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    runtime.render(populatedScene({ fields: 2, streams: 2, ambient: 0, bursts: 0 }), { now: 0, delta: 0, elapsed: 0 }, 'ultra');
    const originalGraphics = [...pixi.graphics];
    const originalFields = originalGraphics.slice(1, 3);
    const originalPackets = [...pixi.sprites];
    const replacement = populatedScene({ fields: 2, streams: 2, ambient: 0, bursts: 0 });
    const replaced: EffectScene = {
      ...replacement,
      fields: replacement.fields.map((value, index) => ({ ...value, id: `new-f${index}`, x: 50 + index })),
      streams: replacement.streams.map((value, index) => ({ ...value, edgeId: `new-s${index}` })),
    };
    runtime.render(replaced, { now: 1, delta: 1, elapsed: 1 }, 'ultra');
    expect(pixi.graphics.length).toBe(originalGraphics.length + 4);
    expect(pixi.sprites.length).toBe(originalPackets.length + 2);
    expect(originalFields.map((display) => display.x)).toEqual([0, 1]);
    expect(originalPackets.every((packet) => packet.alpha === 0)).toBe(true);
    runtime.render(replaced, { now: 180, delta: 179, elapsed: 180 }, 'ultra');
    expect(originalPackets.every((packet) => packet.alpha === 0)).toBe(true);
    runtime.render(replaced, { now: 181, delta: 1, elapsed: 181 }, 'ultra');
    expect(originalFields.map((display) => display.x)).toEqual([0, 1]);
    expect(runtime.getE2eRenderedAlignment?.()?.fields?.map(({ x }) => x)).toEqual([50, 51]);
  });

  it('enforces the active tier after Ultra to Balanced and reports only Balanced caps', async () => {
    const pixi = fakePixiModule();
    const runtime = await createLoadedPixiRuntime(pixi.module as never, fakeCanvas(), { width: 100, height: 100, resolution: 1 });
    runtime.render(populatedScene({
      fields: EFFECT_LIMITS.ultra.fields,
      streams: EFFECT_LIMITS.ultra.streams,
      ambient: EFFECT_LIMITS.ultra.ambient,
      bursts: EFFECT_LIMITS.ultra.bursts,
    }), tick, 'ultra');
    const allocatedUltra = [...pixi.particles];
    runtime.render(populatedScene({
      fields: EFFECT_LIMITS.ultra.fields,
      streams: EFFECT_LIMITS.ultra.streams,
      ambient: EFFECT_LIMITS.ultra.ambient,
      bursts: EFFECT_LIMITS.ultra.bursts,
    }), { ...tick, now: 1_001 }, 'balanced');
    expect(runtime.getDiagnostics().poolCounts).toEqual({
      fields: EFFECT_LIMITS.balanced.fields,
      streams: EFFECT_LIMITS.balanced.streams,
      ambient: EFFECT_LIMITS.balanced.ambient,
      bursts: EFFECT_LIMITS.balanced.bursts,
    });
    expect(allocatedUltra.slice(0, EFFECT_LIMITS.balanced.ambient).every((particle) => particle.alpha > 0)).toBe(true);
    expect(allocatedUltra.slice(EFFECT_LIMITS.balanced.ambient).every((particle) => particle.alpha === 0)).toBe(true);
    runtime.render(populatedScene({
      fields: EFFECT_LIMITS.ultra.fields,
      streams: EFFECT_LIMITS.ultra.streams,
      ambient: EFFECT_LIMITS.ultra.ambient,
      bursts: EFFECT_LIMITS.ultra.bursts,
    }), { ...tick, now: 1_002 }, 'ultra');
    expect(pixi.particles).toHaveLength(EFFECT_LIMITS.ultra.ambient);
    expect(pixi.particles.every((particle) => particle.alpha > 0)).toBe(true);
    expect(runtime.getDiagnostics().poolCounts.ambient).toBe(EFFECT_LIMITS.ultra.ambient);
  });

  it('static fallback switches visibility synchronously and destroys idempotently', () => {
    const context = new Proxy({}, { get: () => vi.fn() }) as unknown as CanvasRenderingContext2D;
    const canvas = fakeCanvas() as HTMLCanvasElement & { getContext?: () => CanvasRenderingContext2D };
    canvas.getContext = () => context;
    const renderer = {
      createCanvas: vi.fn(() => canvas), killLayer: vi.fn(), on: vi.fn(), off: vi.fn(),
      getDimensions: () => ({ width: 100, height: 100 }), getRenderParams: () => ({ pixelRatio: 1 }),
      graphToViewport: ({ x, y }: { x: number; y: number }) => ({ x, y }), scaleSize: (value: number) => value,
    };
    const graph = { hasNode: () => false } as never;
    const fallback = createCanvasHaloLayer(renderer, graph, () => new Set(), () => ({}));
    fallback.hide({ immediate: true });
    expect(fallback.visible).toBe(false); expect(canvas.style.visibility).toBe('hidden'); expect(canvas.style.opacity).toBe('0');
    fallback.show({ immediate: true });
    expect(fallback.visible).toBe(true); expect(canvas.style.visibility).toBe('visible'); expect(canvas.style.opacity).toBe('1');
    fallback.destroy(); fallback.destroy();
    expect(renderer.killLayer).toHaveBeenCalledOnce();
  });
});
