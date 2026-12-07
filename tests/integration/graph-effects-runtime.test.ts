import { describe, expect, it, vi } from 'vitest';
import type { GraphEffectsState, PixiEffectsStatus } from '../../src/renderer/effects/effects-types';
import {
  GraphEffectsRuntime,
  type GraphEffectsRuntimeDependencies,
} from '../../src/renderer/effects/graph-effects-runtime';
import { createGraph } from '../../src/renderer/graph/create-graph';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';

const initialView: GraphEffectsState = Object.freeze({
  snapshotGeneration: 1,
  mode: 'galaxy',
  qualityPreference: 'auto',
  reducedMotion: false,
  prioritizedEdgeIds: Object.freeze([]),
  temporal: Object.freeze({ isPlaying: false, playbackRate: 1, activeEntityIds: Object.freeze([]), futureEntityIds: Object.freeze([]) }),
});

function harness(options: { mountReject?: boolean; current?: boolean; realQuality?: boolean } = {}) {
  let now = 0;
  const frameCallbacks = new Map<number, (time: number) => void>();
  let nextFrame = 1;
  let status: PixiEffectsStatus = 'unmounted';
  let statusListener: ((value: typeof status) => void) | undefined;
  const revision = Object.freeze({ snapshotGeneration: 1, viewGeneration: 0, interactionRevision: 0 });
  const frame = Object.freeze({ ...revision, mode: 'galaxy', reducedMotion: false, width: 100, height: 100, pixelRatio: 1, cameraMoving: false, nodes: Object.freeze([]), edges: Object.freeze([]), neighborIds: new Set<string>(), prioritizedEdgeIds: Object.freeze([]), temporal: initialView.temporal, timing: Object.freeze({ snapshotChangedAt: 0, activeEntityEnteredAt: Object.freeze({}) }) });
  const bridge = {
    setView: vi.fn(() => revision), setInteraction: vi.fn(() => revision), setTemporal: vi.fn(() => revision),
    setTransition: vi.fn(() => revision), createFrame: vi.fn((cameraMoving: boolean) => Object.freeze({ ...frame, cameraMoving })),
    captureRevision: vi.fn(() => revision), isCurrent: vi.fn(() => options.current ?? true), destroy: vi.fn(),
  };
  const layer = {
    get status() { return status; },
    mount: vi.fn(async () => { status = 'initializing'; statusListener?.(status); if (options.mountReject) throw new Error('pixi unavailable'); }),
    updateFrameState: vi.fn(), setQuality: vi.fn(),
    renderFrame: vi.fn(() => { status = 'ready'; statusListener?.(status); return { continuous: false }; }),
    getDiagnostics: vi.fn(() => ({ poolCounts: { fields: 2, streams: 1, ambient: 3, bursts: 1 }, maxCoordinateDriftCssPx: 0 })),
    pause: vi.fn(), resume: vi.fn(), destroy: vi.fn(() => { status = 'destroyed'; statusListener?.(status); }),
  };
  const fallback = { visible: true, show: vi.fn(), hide: vi.fn(), redraw: vi.fn(), destroy: vi.fn() };
  const qualityListeners = new Set<(tier: 'ultra' | 'balanced') => void>();
  const quality = {
    preference: 'auto' as const, tier: 'ultra' as 'ultra' | 'balanced', setPreference: vi.fn(),
    setCameraMoving: vi.fn(), setEffectsActive: vi.fn(), recordFrame: vi.fn(), recordLongTask: vi.fn(),
    subscribe: vi.fn((listener: (tier: 'ultra' | 'balanced') => void) => { qualityListeners.add(listener); return () => qualityListeners.delete(listener); }),
    destroy: vi.fn(),
  };
  let observerActive = false;
  let longTaskSink: ((duration: number, timestamp: number) => void) | undefined;
  const observer = {
    setActive: vi.fn((active: boolean) => { observerActive = active; }),
    disconnect: vi.fn(() => { observerActive = false; }),
    emit: (duration: number, timestamp: number) => { if (observerActive) longTaskSink?.(duration, timestamp); },
  };
  const scheduler = {
    now: () => now,
    requestFrame: (callback: (time: number) => void) => { const id = nextFrame++; frameCallbacks.set(id, callback); return id; },
    cancelFrame: (id: number) => { frameCallbacks.delete(id); },
  };
  const diagnostics = vi.fn();
  const dependencies: GraphEffectsRuntimeDependencies = {
    createBridge: () => bridge,
    createFallback: () => fallback,
    createLayer: (onStatusChange) => { statusListener = onStatusChange as typeof statusListener; return layer; },
    ...(options.realQuality ? {} : { createQuality: () => quality }),
    createLongTaskObserver: (sink) => { longTaskSink = sink; return observer; },
  };
  const renderer = {} as never;
  const runtime = new GraphEffectsRuntime({ renderer, graph: createGraph(baseline as SnapshotV2), initialView, getVisible: () => new Set(), getInteraction: () => ({}), scheduler, onDiagnostics: diagnostics }, dependencies);
  const flush = (at: number) => { now = at; const callbacks = [...frameCallbacks.values()]; frameCallbacks.clear(); callbacks.forEach((callback) => callback(at)); };
  return {
    runtime, bridge, layer, fallback, quality, qualityListeners, observer, diagnostics, flush, scheduler, frameCallbacks,
    setNow: (value: number) => { now = value; },
    emitStatus: (value: PixiEffectsStatus) => { status = value; statusListener?.(value); },
  };
}

describe('GraphEffectsRuntime orchestration', () => {
  it('mounts fallback synchronously and hides it only after a current Pixi frame', async () => {
    const h = harness();
    expect(h.fallback.visible).toBe(true);
    await h.runtime.initialize();
    expect(h.fallback.hide).not.toHaveBeenCalled();
    h.runtime.sigmaRendered();
    h.flush(0);
    expect(h.layer.updateFrameState).toHaveBeenCalledOnce();
    expect(h.fallback.hide).toHaveBeenCalledOnce();
  });

  it('does not hide fallback for a stale first frame', async () => {
    const h = harness({ current: false });
    await h.runtime.initialize();
    h.runtime.sigmaRendered();
    h.flush(0);
    expect(h.fallback.hide).not.toHaveBeenCalled();
  });

  it('contains initialization failure and leaves the fallback active', async () => {
    const h = harness({ mountReject: true });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(h.runtime.initialize()).resolves.toBeUndefined();
    expect(h.fallback.show).toHaveBeenCalledWith({ immediate: true });
    expect(error).toHaveBeenCalledOnce();
    h.runtime.cameraChanged();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('shows fallback synchronously on context loss', async () => {
    const h = harness();
    await h.runtime.initialize();
    h.emitStatus('context-lost');
    expect(h.fallback.show).toHaveBeenCalledWith({ immediate: true });
    expect(h.observer.setActive).toHaveBeenLastCalledWith(false);
  });

  it('schedules one current frame when an idle restored layer publishes initializing', async () => {
    const h = harness();
    await h.runtime.initialize();
    h.flush(0);
    expect(h.fallback.hide).toHaveBeenCalledOnce();

    h.emitStatus('context-lost');
    h.emitStatus('initializing');

    expect(h.frameCallbacks.size).toBe(1);
    expect(h.fallback.hide).toHaveBeenCalledOnce();
    h.flush(1);
    expect(h.fallback.hide).toHaveBeenCalledTimes(2);
    expect(h.diagnostics).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready' }));
  });

  it('publishes status diagnostics synchronously once per changed status', async () => {
    const h = harness();
    await h.runtime.initialize();
    h.flush(0);
    h.diagnostics.mockClear();

    h.emitStatus('context-lost');
    expect(h.diagnostics).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'context-lost' }));
    h.emitStatus('context-lost');
    expect(h.diagnostics).toHaveBeenCalledOnce();

    h.emitStatus('initializing');
    expect(h.diagnostics).toHaveBeenCalledTimes(2);
    expect(h.diagnostics).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'initializing' }));
    h.emitStatus('initializing');
    expect(h.diagnostics).toHaveBeenCalledTimes(2);
  });

  it('forwards long tasks only while effects are active', async () => {
    const h = harness();
    await h.runtime.initialize();
    h.observer.emit(140, 1);
    expect(h.quality.recordLongTask).not.toHaveBeenCalled();
    h.runtime.sigmaRendered();
    h.flush(1);
    h.observer.emit(140, 2);
    expect(h.quality.recordLongTask).toHaveBeenCalledWith(140, 2);
    h.runtime.setDocumentVisible(false);
    h.observer.emit(140, 3);
    expect(h.quality.recordLongTask).toHaveBeenCalledOnce();
  });

  it('keeps camera moving through the exact 160 ms scheduler boundary', async () => {
    const h = harness();
    await h.runtime.initialize();
    h.setNow(10);
    h.runtime.cameraChanged();
    h.flush(10);
    expect(h.bridge.createFrame).toHaveBeenLastCalledWith(true);
    h.flush(169);
    expect(h.bridge.createFrame).toHaveBeenLastCalledWith(true);
    h.flush(170);
    expect(h.bridge.createFrame).toHaveBeenLastCalledWith(false);
    expect(h.quality.setCameraMoving).toHaveBeenLastCalledWith(false);
  });

  it('forwards state boundaries once and ignores content-identical updates', async () => {
    const h = harness();
    await h.runtime.initialize();
    const visible = new Set(['owner:fatalatra']);
    h.runtime.setView(initialView, visible);
    h.runtime.setView(initialView, new Set(visible));
    h.runtime.setInteraction({ selectedEntityId: 'owner:fatalatra' });
    h.runtime.setInteraction({ selectedEntityId: 'owner:fatalatra' });
    expect(h.bridge.setView).toHaveBeenCalledOnce();
    expect(h.bridge.setInteraction).toHaveBeenCalledTimes(2); // constructor + one real change
  });

  it('applies a real quality tier change once and publishes changed diagnostics once', async () => {
    // Since 71c26ef Auto starts on Balanced and never auto-upgrades, so a long task can
    // no longer trigger an Ultra -> Balanced downgrade. The only real tier change left
    // is an explicit user preference switch, driven here through setView.
    const h = harness({ realQuality: true });
    await h.runtime.initialize();
    h.runtime.sigmaRendered();
    h.flush(1);
    h.runtime.setView({ ...initialView, qualityPreference: 'ultra' }, new Set());
    expect(h.layer.setQuality).toHaveBeenCalledWith('ultra');
    expect(h.layer.setQuality).toHaveBeenCalledTimes(2); // initial Balanced mount + one real change
    expect(h.frameCallbacks.size).toBe(1);
    h.flush(2);
    expect(h.diagnostics).toHaveBeenCalledTimes(3); // initializing, ready, then ultra tier
  });

  it('fails soft once on a terminal layer status and leaves public callbacks callable', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await h.runtime.initialize();
    Object.defineProperty(h.layer, 'status', { configurable: true, get: () => 'disabled' });
    h.runtime.sigmaRendered();
    h.flush(0);
    h.runtime.sigmaRendered();
    h.runtime.cameraChanged();
    expect(h.fallback.show).toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('disconnects telemetry and prevents late initialization resurrection after destroy', async () => {
    const h = harness();
    const pending = h.runtime.initialize();
    h.runtime.destroy();
    await pending;
    expect(h.observer.disconnect).toHaveBeenCalledOnce();
    expect(h.fallback.destroy).toHaveBeenCalledOnce();
    expect(h.layer.destroy).toHaveBeenCalledOnce();
    expect(h.frameCallbacks.size).toBe(0);
  });
});
