import Graph from 'graphology';
import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import {
  createGraph,
  type MemoryEdgeAttributes,
  type MemoryGraph,
  type MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import type { GraphView } from '../../src/renderer/graph/graph-view';
import type { GraphEffectsState } from '../../src/renderer/effects/effects-types';
import type { GraphEffectsRuntimePort } from '../../src/renderer/effects/graph-effects-runtime';
import { getNeighborhood } from '../../src/renderer/graph/neighborhood';
import { LayoutRegistry } from '../../src/renderer/graph/layout-registry';
import {
  SigmaGraphView,
  type AnimationScheduler,
  type SigmaRendererFactory,
  type SigmaRendererPort,
  type SigmaRendererSettings,
} from '../../src/renderer/graph/sigma-graph-view';
import { createAppearanceReducers } from '../../src/renderer/graph/appearance-reducers';
import { drawAtlasNodeHover } from '../../src/renderer/graph/draw-atlas-node-hover';
import { drawViewportSafeNodeLabel } from '../../src/renderer/graph/label-policy';

const snapshot = baseline as SnapshotV2;

it('draws hover chrome without painting a second label (labels stay on the labels layer)', () => {
  const fills: string[] = [];
  const labels: string[] = [];
  let fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  const context = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => fills.push(String(fillStyle))),
    stroke: vi.fn(),
    measureText: vi.fn(() => ({ width: 84 })),
    fillText: vi.fn((text: string) => labels.push(text)),
    set fillStyle(value: string | CanvasGradient | CanvasPattern) { fillStyle = value; },
    get fillStyle() { return fillStyle; },
    font: '',
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    shadowBlur: 0,
    shadowColor: '',
    lineWidth: 1,
    strokeStyle: '',
  } as unknown as CanvasRenderingContext2D;

  drawAtlasNodeHover(
    context,
    { x: 40, y: 30, size: 10, label: 'signal-platform', color: '#ff6a2c' },
    {
      labelSize: 12,
      labelFont: 'Inter',
      labelWeight: 'normal',
      labelColor: { color: '#eef1f5' },
    } as Parameters<typeof drawAtlasNodeHover>[2],
  );

  expect(fills).toContain('#ff6a2c');
  expect(labels).toEqual([]);
});

function cloneSnapshot(): SnapshotV2 {
  return structuredClone(snapshot);
}

class FakeCamera {
  state = { x: 0.5, y: 0.5, angle: 0, ratio: 1 };
  readonly animateCalls: Array<Partial<typeof this.state>> = [];
  readonly setStateCalls: Array<Partial<typeof this.state>> = [];
  readonly listeners = new Set<(state: typeof this.state) => void>();

  get ratio(): number {
    return this.state.ratio;
  }

  getBoundedRatio(ratio: number): number {
    return Math.max(0.035, Math.min(4, ratio));
  }

  animate(state: Partial<typeof this.state>): Promise<void> {
    this.animateCalls.push(state);
    this.state = { ...this.state, ...state };
    for (const listener of this.listeners) listener(this.state);
    return Promise.resolve();
  }

  setState(state: Partial<typeof this.state>): this {
    this.setStateCalls.push(state);
    this.state = { ...this.state, ...state };
    for (const listener of this.listeners) listener(this.state);
    return this;
  }

  on(_event: 'updated', listener: (state: typeof this.state) => void): this {
    this.listeners.add(listener);
    return this;
  }

  off(_event: 'updated', listener: (state: typeof this.state) => void): this {
    this.listeners.delete(listener);
    return this;
  }
}

class FakeRenderer {
  readonly camera = new FakeCamera();
  readonly handlers = new Map<string, Set<(payload?: unknown) => void>>();
  readonly offEvents: string[] = [];
  readonly layerContext = new Proxy({
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  }, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      return vi.fn();
    },
    set(target, property, value) {
      Reflect.set(target, property, value);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  readonly layerCanvas = {
    style: {} as CSSStyleDeclaration,
    width: 0,
    height: 0,
    getContext: vi.fn(() => this.layerContext),
    setAttribute: vi.fn(),
  } as unknown as HTMLCanvasElement;
  settings: SigmaRendererSettings;
  refreshCount = 0;
  scheduledRefreshCount = 0;
  killCount = 0;

  constructor(readonly graph: MemoryGraph, settings: SigmaRendererSettings) {
    this.settings = settings;
  }

  on(event: string, handler: (payload?: unknown) => void): this {
    const handlers = this.handlers.get(event) ?? new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
    return this;
  }

  off(event: string, handler: (payload?: unknown) => void): this {
    this.offEvents.push(event);
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }

  setSettings(settings: Partial<SigmaRendererSettings>): this {
    this.settings = { ...this.settings, ...settings };
    return this;
  }

  refresh(): this {
    this.refreshCount += 1;
    return this;
  }

  scheduleRefresh(): this {
    this.scheduledRefreshCount += 1;
    return this;
  }

  createCanvas(): HTMLCanvasElement {
    return this.layerCanvas;
  }

  killLayer(): void {}

  getCamera(): FakeCamera {
    return this.camera;
  }

  getNodeDisplayData(id: string): { x: number; y: number } | undefined {
    if (!this.graph.hasNode(id)) return undefined;
    const { x, y } = this.graph.getNodeAttributes(id);
    return { x, y };
  }

  getDimensions(): { width: number; height: number } {
    return { width: 1200, height: 800 };
  }

  getRenderParams(): { pixelRatio: number } {
    return { pixelRatio: 1 };
  }

  graphToViewport(point: { x: number; y: number }): { x: number; y: number } {
    return { x: point.x * 1200, y: point.y * 800 };
  }

  scaleSize(value: number): number {
    return value;
  }

  kill(): void {
    this.killCount += 1;
    this.handlers.clear();
  }
}

class FakeScheduler implements AnimationScheduler {
  nowValue = 0;
  nextId = 1;
  readonly callbacks = new Map<number, (time: number) => void>();

  now(): number {
    return this.nowValue;
  }

  requestFrame(callback: (time: number) => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.callbacks.set(id, callback);
    return id;
  }

  cancelFrame(id: number): void {
    this.callbacks.delete(id);
  }

  advance(milliseconds: number): void {
    this.nowValue += milliseconds;
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of callbacks) callback(this.nowValue);
  }
}

function fakeContainer(): HTMLElement {
  return {
    ownerDocument: {
      defaultView: undefined,
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  } as unknown as HTMLElement;
}

function makeHarness(
  callbacks: ConstructorParameters<typeof SigmaGraphView>[2] = {},
  visualMode?: 'galaxy',
) {
  const graph = createGraph(snapshot);
  const layouts = new LayoutRegistry(snapshot.layouts);
  const rendererInstances: FakeRenderer[] = [];
  const factory: SigmaRendererFactory = (factoryGraph, _container, settings) => {
    const renderer = new FakeRenderer(factoryGraph, settings);
    rendererInstances.push(renderer);
    return renderer as unknown as SigmaRendererPort;
  };
  const scheduler = new FakeScheduler();
  const effectsRuntime: GraphEffectsRuntimePort = {
    initialize: vi.fn(async () => undefined),
    setView: vi.fn(),
    setInteraction: vi.fn(),
    transitionStarted: vi.fn(),
    transitionSettled: vi.fn(),
    cameraChanged: vi.fn(),
    sigmaRendered: vi.fn(),
    resized: vi.fn(),
    setDocumentVisible: vi.fn(),
    destroy: vi.fn(),
  };
  const view = new SigmaGraphView(graph, layouts, callbacks, {
    rendererFactory: factory,
    scheduler,
    effectsRuntimeFactory: () => effectsRuntime,
    visualMode,
  });
  return { graph, layouts, rendererInstances, scheduler, effectsRuntime, view };
}

describe('typed Graphology model and neighborhoods', () => {
  it('creates all 79 entities and 83 typed relationships from the canonical import', () => {
    const graph = createGraph(snapshot);
    const relationship = snapshot.relationships[0];

    expect(graph).toBeInstanceOf(Graph);
    expect(graph.order).toBe(79);
    expect(graph.size).toBe(83);
    expect(graph.getEdgeAttributes(relationship.id)).toMatchObject({
      type: relationship.type,
      confidence: relationship.confidence,
      sourceRef: relationship.sourceRef,
    });
  });

  it('rejects self-loops and clones and freezes retained evidence references', () => {
    const selfLoop = cloneSnapshot();
    selfLoop.relationships[0] = {
      ...selfLoop.relationships[0],
      target: selfLoop.relationships[0].source,
    };
    expect(() => createGraph(selfLoop)).toThrow(/self-loop/u);

    const source = cloneSnapshot();
    const bucket = source.entities.find((entity) => entity.evidenceRefs?.length)!;
    const graph = createGraph(source);
    const graphRefs = graph.getNodeAttribute(bucket.id, 'evidenceRefs')!;
    const originalLength = graphRefs.length;
    bucket.evidenceRefs!.push(source.entities.find((entity) => entity.type === 'commit')!.id);

    expect(graphRefs).toHaveLength(originalLength);
    expect(Object.isFrozen(graphRefs)).toBe(true);
    expect(() => graphRefs.push('commit:00000000000000000000')).toThrow(TypeError);
  });

  it('traverses incoming directed edges for one-hop context and keeps immutable output', () => {
    const graph = createGraph(snapshot);
    const incoming = snapshot.relationships.find((relationship) => relationship.type === 'activityOf')!;
    const neighborhood = getNeighborhood(graph, incoming.target, 1);

    expect(neighborhood.nodeIds.has(incoming.source)).toBe(true);
    expect(neighborhood.edgeIds.has(incoming.id)).toBe(true);
    expect(Object.isFrozen(neighborhood.nodeIds)).toBe(true);
  });
});

describe('Sigma renderer lifecycle seam', () => {
  it('exposes the effects-state boundary on the shared graph contract', () => {
    const state = {} as GraphEffectsState;
    const setEffectsState = vi.fn();
    const view = { setEffectsState } as unknown as GraphView;
    view.setEffectsState(state);
    expect(setEffectsState).toHaveBeenCalledWith(state);
  });
  it('creates one renderer, reuses it for controlled updates, bridges current callbacks, and cleans up', async () => {
    const firstSelect = vi.fn();
    const secondSelect = vi.fn();
    const hover = vi.fn();
    const ratio = vi.fn();
    const { graph, rendererInstances, effectsRuntime, view } = makeHarness({
      onSelectEntity: firstSelect,
      onHoverEntity: hover,
      onCameraRatioChange: ratio,
    });
    const container = fakeContainer();
    view.mount(container);
    view.mount(container);
    await view.transitionTo('galaxy', false);
    const renderer = rendererInstances[0];
    const repositoryId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'repository')!;

    expect(rendererInstances).toHaveLength(1);
    renderer.emit('clickNode', { node: repositoryId });
    renderer.emit('enterNode', { node: repositoryId });
    renderer.emit('leaveNode', { node: repositoryId });
    expect(firstSelect).toHaveBeenCalledWith(repositoryId);
    expect(hover).toHaveBeenCalledWith(repositoryId);
    expect(hover).toHaveBeenLastCalledWith(undefined);

    view.setCallbacks({ onSelectEntity: secondSelect, onHoverEntity: hover, onCameraRatioChange: ratio });
    view.setVisibility(new Set([repositoryId]));
    view.setInteraction({ selectedEntityId: repositoryId });
    renderer.emit('clickStage', {});
    renderer.camera.setState({ ratio: 0.8 });

    expect(rendererInstances).toHaveLength(1);
    expect(secondSelect).toHaveBeenCalledWith(undefined);
    expect(ratio).toHaveBeenCalledWith(0.8);
    expect(renderer.settings.nodeReducer?.(repositoryId, graph.getNodeAttributes(repositoryId))).toMatchObject({
      hidden: false,
      highlighted: true,
    });

    view.destroy();
    renderer.emit('clickNode', { node: repositoryId });
    expect(secondSelect).toHaveBeenCalledTimes(1);
    expect(renderer.killCount).toBe(1);
    expect(renderer.offEvents).toEqual(expect.arrayContaining([
      'clickNode', 'clickStage', 'enterNode', 'leaveNode',
    ]));
    expect(renderer.camera.listeners.size).toBe(0);
    expect(effectsRuntime.destroy).toHaveBeenCalledTimes(1);
  });

  it('uses viewport-safe drawing and culls forced labels that cross neighboring nodes', async () => {
    const { graph, rendererInstances, view } = makeHarness();
    const repositoryIds = graph.nodes()
      .filter((id) => graph.getNodeAttribute(id, 'type') === 'repository')
      .slice(0, 2);
    graph.mergeNodeAttributes(repositoryIds[0]!, { x: 0.5, y: 0.5 });
    graph.mergeNodeAttributes(repositoryIds[1]!, { x: 0.501, y: 0.501 });

    view.mount(fakeContainer());
    await expect(view.rendererReady()).resolves.toBe(true);
    // Selected label is required; the overlapping neighbor is culled.
    view.setInteraction({ selectedEntityId: repositoryIds[1]! });
    view.setPrioritizedLabels(repositoryIds);
    const renderer = rendererInstances[0]!;
    const reducer = renderer.settings.nodeReducer!;

    expect(renderer.settings.defaultDrawNodeLabel).toBe(drawViewportSafeNodeLabel);
    expect(reducer(repositoryIds[0]!, graph.getNodeAttributes(repositoryIds[0]!)).label).toBeNull();
    expect(reducer(repositoryIds[1]!, graph.getNodeAttributes(repositoryIds[1]!)).label)
      .toBe(graph.getNodeAttribute(repositoryIds[1]!, 'label'));
    view.destroy();
  });

  it('forwards exact renderer and transition hooks without effects scheduling Sigma refresh', async () => {
    const { rendererInstances, scheduler, effectsRuntime, view } = makeHarness();
    view.mount(fakeContainer());
    await view.transitionTo('galaxy', false);
    const renderer = rendererInstances[0];
    const scheduledBefore = renderer.scheduledRefreshCount;

    renderer.camera.setState({ ratio: 0.9 });
    renderer.emit('afterRender');
    renderer.emit('resize');
    const transition = view.transitionTo('blueprint', false);
    await Promise.resolve();
    scheduler.advance(260);
    await transition;

    expect(effectsRuntime.cameraChanged).toHaveBeenCalledOnce();
    expect(effectsRuntime.sigmaRendered).toHaveBeenCalledOnce();
    expect(effectsRuntime.resized).toHaveBeenCalledOnce();
    expect(effectsRuntime.transitionStarted).toHaveBeenCalledWith(expect.objectContaining({ layout: 'blueprint', animated: true }));
    expect(effectsRuntime.transitionSettled).toHaveBeenCalledWith(expect.objectContaining({ layout: 'blueprint', duration: 260 }));
    expect(renderer.scheduledRefreshCount - scheduledBefore).toBe(2); // existing position transition only
    view.destroy();
  });

  it('uses the Galaxy movement policy and coalesces camera settling into one refresh', async () => {
    vi.useFakeTimers();
    try {
      const { rendererInstances, view } = makeHarness({}, 'galaxy');
      view.mount(fakeContainer());
      await expect(view.rendererReady()).resolves.toBe(true);
      const renderer = rendererInstances[0]!;
      const scheduledBeforeMove = renderer.scheduledRefreshCount;

      expect(renderer.settings).toMatchObject({
        hideEdgesOnMove: true,
        hideLabelsOnMove: true,
      });

      renderer.camera.setState({ ratio: 0.9 });
      vi.advanceTimersByTime(95);
      expect(renderer.scheduledRefreshCount).toBe(scheduledBeforeMove);

      renderer.camera.setState({ ratio: 0.8 });
      vi.advanceTimersByTime(95);
      expect(renderer.scheduledRefreshCount).toBe(scheduledBeforeMove);
      vi.advanceTimersByTime(1);
      expect(renderer.scheduledRefreshCount).toBe(scheduledBeforeMove + 1);

      vi.advanceTimersByTime(96);
      expect(renderer.scheduledRefreshCount).toBe(scheduledBeforeMove + 1);
      view.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates one effects runtime, keeps Sigma hit callbacks authoritative, and removes document listeners', async () => {
    const graph = createGraph(snapshot);
    const layouts = new LayoutRegistry(snapshot.layouts);
    const renderer = new FakeRenderer(graph, {});
    const selected = vi.fn();
    const runtime = {
      initialize: vi.fn(() => new Promise<void>(() => undefined)), setView: vi.fn(), setInteraction: vi.fn(),
      transitionStarted: vi.fn(), transitionSettled: vi.fn(), cameraChanged: vi.fn(), sigmaRendered: vi.fn(),
      resized: vi.fn(), setDocumentVisible: vi.fn(), destroy: vi.fn(),
    } satisfies GraphEffectsRuntimePort;
    const runtimeFactory = vi.fn(() => runtime);
    const container = fakeContainer();
    const view = new SigmaGraphView(graph, layouts, { onSelectEntity: selected }, {
      rendererFactory: () => renderer as unknown as SigmaRendererPort,
      scheduler: new FakeScheduler(),
      effectsRuntimeFactory: runtimeFactory,
    });

    view.mount(container);
    await expect(view.rendererReady()).resolves.toBe(true);
    const repositoryId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'repository')!;
    renderer.emit('clickNode', { node: repositoryId });
    expect(selected).toHaveBeenCalledWith(repositoryId);
    expect(runtimeFactory).toHaveBeenCalledOnce();
    expect(runtime.initialize).toHaveBeenCalledOnce();

    view.destroy();
    expect(runtime.destroy).toHaveBeenCalledOnce();
    expect(container.ownerDocument.removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    renderer.emit('clickNode', { node: repositoryId });
    expect(selected).toHaveBeenCalledOnce();
  });

  it('cancels a pending transition cleanly when destroyed before lazy renderer resolution', async () => {
    const graph = createGraph(snapshot);
    const layouts = new LayoutRegistry(snapshot.layouts);
    let resolveFactory!: (renderer: SigmaRendererPort) => void;
    const factoryPromise = new Promise<SigmaRendererPort>((resolve) => {
      resolveFactory = resolve;
    });
    const renderer = new FakeRenderer(graph, {}) as unknown as SigmaRendererPort;
    const view: GraphView = new SigmaGraphView(graph, layouts, {}, {
      rendererFactory: () => factoryPromise,
      effectsRuntimeFactory: () => ({
        initialize: vi.fn(async () => undefined), setView: vi.fn(), setInteraction: vi.fn(),
        transitionStarted: vi.fn(), transitionSettled: vi.fn(), cameraChanged: vi.fn(),
        sigmaRendered: vi.fn(), resized: vi.fn(), setDocumentVisible: vi.fn(), destroy: vi.fn(),
      }),
      scheduler: new FakeScheduler(),
    });

    view.mount(fakeContainer());
    const pending = view.transitionTo('blueprint', false);
    view.destroy();
    resolveFactory(renderer);

    await expect(pending).resolves.toBeUndefined();
    await Promise.resolve();
    expect((renderer as unknown as FakeRenderer).killCount).toBe(1);
  });

  it('keeps the newest rapid transition and applies reduced-motion coordinates immediately', async () => {
    const { graph, layouts, scheduler, view } = makeHarness();
    view.mount(fakeContainer());
    await view.transitionTo('galaxy', false);

    const first = view.transitionTo('blueprint', false);
    await Promise.resolve();
    const second = view.transitionTo('chronicle', false);
    await Promise.resolve();
    scheduler.advance(260);
    await Promise.all([first, second]);

    const entityId = graph.nodes()[0];
    expect(graph.getNodeAttributes(entityId)).toMatchObject(layouts.get('chronicle', entityId));

    const reduced = view.transitionTo('blueprint', true);
    expect(graph.getNodeAttributes(entityId)).toMatchObject(layouts.get('blueprint', entityId));
    await reduced;
    view.destroy();
  });

  it('executes focus, fit, zoom, and reset with animated and reduced-motion camera paths', async () => {
    const { graph, rendererInstances, view } = makeHarness();
    view.mount(fakeContainer());
    await view.transitionTo('galaxy', false);
    const renderer = rendererInstances[0];
    const repositoryId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'repository')!;

    await view.focusEntity(repositoryId);
    await view.fit();
    await view.zoomBy(2);
    await view.reset();
    expect(renderer.camera.animateCalls).toHaveLength(4);

    await view.transitionTo('chronicle', true);
    await view.reset();
    expect(renderer.camera.setStateCalls.length).toBeGreaterThan(0);
    await expect(view.zoomBy(0)).rejects.toThrow(/positive finite/u);
    view.destroy();
  });

  it('copies ordered forced labels and preserves selected, repository, domain priority after caller mutation', async () => {
    const { graph, rendererInstances, view } = makeHarness();
    view.mount(fakeContainer());
    await view.transitionTo('galaxy', false);
    const renderer = rendererInstances[0];
    const selectedId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'artifact')!;
    const repositoryId = graph.getNodeAttribute(selectedId, 'repositoryId')!;
    const domainId = graph.getNodeAttribute(selectedId, 'domainId')!;
    const childId = graph.nodes().find((id) => (
      id !== selectedId
      && ['module', 'artifact'].includes(graph.getNodeAttribute(id, 'type'))
    ))!;
    const callerIds = [selectedId, repositoryId, domainId];

    graph.mergeNodeAttributes(selectedId, { x: 0.15, y: 0.2 });
    graph.mergeNodeAttributes(repositoryId, { x: 0.5, y: 0.5 });
    graph.mergeNodeAttributes(domainId, { x: 0.82, y: 0.8 });

    view.setVisibility(new Set(graph.nodes()));
    view.setInteraction({ selectedEntityId: selectedId });
    view.setPrioritizedLabels(callerIds);
    callerIds.splice(0, callerIds.length, childId);

    const reducer = renderer.settings.nodeReducer!;
    const selected = reducer(selectedId, graph.getNodeAttributes(selectedId));
    const repository = reducer(repositoryId, graph.getNodeAttributes(repositoryId));
    const domain = reducer(domainId, graph.getNodeAttributes(domainId));
    const child = reducer(childId, graph.getNodeAttributes(childId));

    expect(selected.forceLabel).toBe(true);
    expect(repository.forceLabel).toBe(true);
    expect(domain.forceLabel).toBe(true);
    expect(selected.zIndex).toBeGreaterThan(repository.zIndex!);
    expect(repository.zIndex).toBeGreaterThan(domain.zIndex!);
    expect(child.forceLabel).toBe(false);
    view.destroy();
  });

  it('forces only the owner label when no mode-specific priorities are supplied', () => {
    const graph = createGraph(snapshot);
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {});
    const ownerId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'owner')!;
    const domainId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'domain')!;
    const repositoryId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'repository')!;
    const childId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'artifact')!;

    expect(reducers.nodeReducer(ownerId, graph.getNodeAttributes(ownerId)).forceLabel).toBe(true);
    expect(reducers.nodeReducer(domainId, graph.getNodeAttributes(domainId)).forceLabel).toBe(false);
    expect(reducers.nodeReducer(repositoryId, graph.getNodeAttributes(repositoryId)).forceLabel).toBe(false);
    expect(reducers.nodeReducer(childId, graph.getNodeAttributes(childId)).forceLabel).toBe(false);
  });
});
