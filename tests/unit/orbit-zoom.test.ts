import Graph from 'graphology';
import { describe, expect, it, vi } from 'vitest';
import type { GraphEffectsRuntimePort } from '../../src/renderer/effects/graph-effects-runtime';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import { LayoutRegistry } from '../../src/renderer/graph/layout-registry';
import {
  ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE,
  ORBIT_VIEWPORT_ANCHOR_MIN_SCALE,
  ORBIT_ZOOM_MAX_GROWTH,
  orbitZoomedScreenSize,
  orbitZoomGrowth,
  resolveViewportAnchorActive,
  selectViewportAnchorEdges,
  selectViewportAnchorNodes,
} from '../../src/renderer/graph/orbit-zoom';
import {
  SigmaGraphView,
  type AnimationScheduler,
  type SigmaRendererFactory,
  type SigmaRendererPort,
  type SigmaRendererSettings,
} from '../../src/renderer/graph/sigma-graph-view';

describe('orbit zoom growth', () => {
  it('stays exactly 1 at and beyond the overview ratio', () => {
    expect(orbitZoomGrowth(1)).toBe(1);
    expect(orbitZoomGrowth(4)).toBe(1);
    expect(orbitZoomGrowth(0.999999)).toBeGreaterThan(1);
  });

  it('is defensive about non-positive and non-finite ratios', () => {
    expect(orbitZoomGrowth(0)).toBe(1);
    expect(orbitZoomGrowth(-2)).toBe(1);
    expect(orbitZoomGrowth(Number.NaN)).toBe(1);
    expect(orbitZoomGrowth(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('grows with ratio^-0.75 and clamps at the deepest reachable zoom', () => {
    expect(orbitZoomGrowth(0.25)).toBeCloseTo(4 ** 0.75, 8);
    expect(orbitZoomGrowth(0.055)).toBeCloseTo((1 / 0.055) ** 0.75, 6);
    expect(orbitZoomGrowth(0.055)).toBeLessThan(ORBIT_ZOOM_MAX_GROWTH);
    expect(orbitZoomGrowth(0.001)).toBe(ORBIT_ZOOM_MAX_GROWTH);
  });
});

describe('orbit zoomed screen size', () => {
  it('is byte-identical to the legacy cap discipline at the overview', () => {
    // Raw above the cap shrinks into the cap; raw below it stays untouched.
    expect(orbitZoomedScreenSize(8, 3.2, 1, 8)).toBe(3.2);
    expect(orbitZoomedScreenSize(2, 3.2, 2, 1.41)).toBe(1.41);
    expect(orbitZoomedScreenSize(5.5, 11, 1, 5.5)).toBe(5.5);
  });

  it('grows nodes past the overview instead of pinning them at the cap', () => {
    const growth = orbitZoomGrowth(0.055);
    const raw = 1.6 / Math.sqrt(0.055);
    const effective = orbitZoomedScreenSize(1.6, 3.2, 0.055, raw);
    expect(effective).toBeCloseTo(1.6 * growth, 8);
    expect(effective).toBeGreaterThan(raw);
    // And it clears the legacy label threshold (12 px) at deep zoom.
    expect(effective).toBeGreaterThan(12);
  });

  it('keeps god-sized nodes bounded by the zoom-aware ceiling', () => {
    const growth = orbitZoomGrowth(0.055);
    expect(orbitZoomedScreenSize(8, 3.2, 0.055, 8 / Math.sqrt(0.055)))
      .toBeCloseTo(3.2 * growth, 8);
    expect(orbitZoomedScreenSize(11, 11, 0.055, 11 / Math.sqrt(0.055)))
      .toBeCloseTo(11 * growth, 8);
  });
});

describe('viewport anchor activation hysteresis', () => {
  it('activates at the entry scale and deactivates below the exit scale', () => {
    expect(resolveViewportAnchorActive(ORBIT_VIEWPORT_ANCHOR_MIN_SCALE - 0.01, false)).toBe(false);
    expect(resolveViewportAnchorActive(ORBIT_VIEWPORT_ANCHOR_MIN_SCALE, false)).toBe(true);
    expect(resolveViewportAnchorActive(ORBIT_VIEWPORT_ANCHOR_MIN_SCALE - 0.01, true)).toBe(true);
    expect(resolveViewportAnchorActive(ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE, true)).toBe(true);
    expect(resolveViewportAnchorActive(ORBIT_VIEWPORT_ANCHOR_EXIT_SCALE - 0.01, true)).toBe(false);
  });

  it('keeps the current state for non-finite scales', () => {
    expect(resolveViewportAnchorActive(Number.NaN, true)).toBe(true);
    expect(resolveViewportAnchorActive(Number.NaN, false)).toBe(false);
  });
});

describe('viewport anchor node selection', () => {
  it('ranks in-view candidates by distance to the center, then id, and slices the limit', () => {
    const selection = selectViewportAnchorNodes([
      { id: 'far', x: 1100, y: 700 },
      { id: 'center-b', x: 610, y: 400 },
      { id: 'center-a', x: 600, y: 400 },
      { id: 'outside', x: -500, y: -500 },
    ], 1200, 800, 2);

    expect(selection.inViewIds).toEqual(['center-a', 'center-b']);
    expect(selection.nearestId).toBeUndefined();
  });

  it('counts candidates inside the inflated margin as in view', () => {
    // 12% of min(1200, 800) = 96 px margin outside the viewport.
    const selection = selectViewportAnchorNodes([
      { id: 'edge', x: -90, y: 400 },
      { id: 'void-far', x: -5000, y: 400 },
    ], 1200, 800);

    expect(selection.inViewIds).toEqual(['edge']);
  });

  it('reports the globally nearest candidate when the viewport is a true void', () => {
    const selection = selectViewportAnchorNodes([
      { id: 'remote', x: 9000, y: 9000 },
      { id: 'nearest', x: -300, y: -200 },
      { id: 'mid', x: 5000, y: 400 },
    ], 1200, 800);

    expect(selection.inViewIds).toEqual([]);
    expect(selection.nearestId).toBe('nearest');
  });

  it('breaks distance ties by id for determinism', () => {
    const selection = selectViewportAnchorNodes([
      { id: 'b', x: 700, y: 400 },
      { id: 'a', x: 500, y: 400 },
    ], 1200, 800);

    expect(selection.inViewIds).toEqual(['a', 'b']);
  });

  it('rejects invalid viewports and limits', () => {
    expect(() => selectViewportAnchorNodes([], 0, 800)).toThrow(TypeError);
    expect(() => selectViewportAnchorNodes([], 1200, Number.NaN)).toThrow(TypeError);
    expect(() => selectViewportAnchorNodes([], 1200, 800, 0)).toThrow(TypeError);
  });
});

describe('viewport anchor edge selection', () => {
  const edges = [
    { id: 'e-remote', source: 'x', target: 'y' },
    { id: 'e-anchor-b', source: 'a', target: 'b' },
    { id: 'e-anchor-a', source: 'a', target: 'c' },
    { id: 'e-dangling', source: 'a', target: 'outside' },
  ];

  it('keeps only edges touching an anchor with both endpoints in the render set, sorted', () => {
    const selected = selectViewportAnchorEdges(
      edges,
      new Set(['a', 'b', 'c', 'x', 'y']),
      new Set(['a', 'b']),
    );

    expect(selected).toEqual(['e-anchor-a', 'e-anchor-b']);
  });

  it('slices deterministically at the limit', () => {
    const selected = selectViewportAnchorEdges(
      edges,
      new Set(['a', 'b', 'c']),
      new Set(['a']),
      1,
    );

    expect(selected).toEqual(['e-anchor-a']);
    expect(() => selectViewportAnchorEdges(edges, new Set(), new Set(), -1)).toThrow(TypeError);
  });
});

// ---------------------------------------------------------------------------
// View-level integration: galaxy anchor + zoom-responsive sizes through the
// mounted SigmaGraphView reducers.
// ---------------------------------------------------------------------------

type FakeCameraState = { x: number; y: number; angle: number; ratio: number };

class FakeCamera {
  state: FakeCameraState = { x: 0, y: 0, angle: 0, ratio: 1 };
  readonly animateCalls: Array<Partial<FakeCameraState>> = [];
  readonly listeners = new Set<(state: FakeCameraState) => void>();

  get ratio(): number {
    return this.state.ratio;
  }

  getBoundedRatio(ratio: number): number {
    return Math.max(0.035, Math.min(4, ratio));
  }

  animate(state: Partial<FakeCameraState>): Promise<void> {
    this.animateCalls.push(state);
    this.state = { ...this.state, ...state };
    for (const listener of this.listeners) listener(this.state);
    return Promise.resolve();
  }

  setState(state: Partial<FakeCameraState>): void {
    this.state = { ...this.state, ...state };
    for (const listener of this.listeners) listener(this.state);
  }

  on(_event: 'updated', listener: (state: FakeCameraState) => void): void {
    this.listeners.add(listener);
  }

  off(_event: 'updated', listener: (state: FakeCameraState) => void): void {
    this.listeners.delete(listener);
  }
}

class FakeAnchorRenderer {
  readonly camera = new FakeCamera();
  readonly handlers = new Map<string, Set<(payload?: unknown) => void>>();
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
  scheduledRefreshCount = 0;

  constructor(readonly graph: MemoryGraph, settings: SigmaRendererSettings) {
    this.settings = settings;
  }

  on(event: string, handler: (payload?: unknown) => void): void {
    const handlers = this.handlers.get(event) ?? new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
  }

  off(event: string, handler: (payload?: unknown) => void): void {
    this.handlers.get(event)?.delete(handler);
  }

  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }

  setSettings(settings: Partial<SigmaRendererSettings>): void {
    this.settings = { ...this.settings, ...settings };
  }

  refresh(): void {}
  scheduleRefresh(): void {
    this.scheduledRefreshCount += 1;
  }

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

  // Camera-aware projection: viewport center is (600, 400).
  graphToViewport(point: { x: number; y: number }): { x: number; y: number } {
    return {
      x: (point.x - this.camera.state.x) / this.camera.state.ratio + 600,
      y: (point.y - this.camera.state.y) / this.camera.state.ratio + 400,
    };
  }

  viewportToFramedGraph(point: { x: number; y: number }): { x: number; y: number } {
    return {
      x: (point.x - 600) * this.camera.state.ratio + this.camera.state.x,
      y: (point.y - 400) * this.camera.state.ratio + this.camera.state.y,
    };
  }

  scaleSize(value: number): number {
    return value / Math.sqrt(this.camera.state.ratio);
  }

  createCanvas(): HTMLCanvasElement {
    return this.layerCanvas;
  }

  killLayer(): void {}
  kill(): void {}
}

class FakeScheduler implements AnimationScheduler {
  nowValue = 0;
  private nextId = 1;
  private readonly callbacks = new Map<number, (time: number) => void>();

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
}

function makeAnchorGraph(): MemoryGraph {
  const graph = new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
    type: 'directed',
    multi: true,
    allowSelfLoops: false,
  });
  const node = (
    id: string,
    type: MemoryNodeAttributes['type'],
    x: number,
    y: number,
    size: number,
  ): void => {
    graph.addNode(id, {
      id,
      type,
      label: id,
      confidence: 'confirmed',
      sourceRef: 'test://source',
      x,
      y,
      size,
      color: '#6cb6ff',
    });
  };
  node('node:a', 'repository', 0, 0, 2.8);
  node('node:b', 'file', 10, 0, 1.6);
  node('node:c', 'repository', 1000, 1000, 2.8);
  node('node:d', 'file', 1010, 1000, 1.6);
  const edge = (id: string, source: string, target: string): void => {
    graph.addDirectedEdgeWithKey(id, source, target, {
      id,
      source,
      target,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: 'test://source',
      size: 0.45,
      color: '#343a45',
    });
  };
  edge('edge:a-b', 'node:a', 'node:b');
  edge('edge:c-d', 'node:c', 'node:d');
  return graph;
}

function makeAnchorHarness() {
  const graph = makeAnchorGraph();
  const point = Object.fromEntries(
    graph.nodes().map((id) => {
      const { x, y } = graph.getNodeAttributes(id);
      return [id, { x, y }];
    }),
  );
  const layouts = new LayoutRegistry({ galaxy: point, blueprint: point, chronicle: point });
  const renderers: FakeAnchorRenderer[] = [];
  const rendererFactory: SigmaRendererFactory = (factoryGraph, _container, settings) => {
    const renderer = new FakeAnchorRenderer(factoryGraph, settings);
    renderers.push(renderer);
    return renderer as unknown as SigmaRendererPort;
  };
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
  const view = new SigmaGraphView(graph, layouts, {}, {
    rendererFactory,
    scheduler: new FakeScheduler(),
    effectsRuntimeFactory: () => effectsRuntime,
    visualMode: 'galaxy',
  });
  const container = {
    ownerDocument: {
      defaultView: undefined,
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  } as unknown as HTMLElement;
  return { graph, renderers, view, container };
}

const ratioAt = (growthBase: number): number => 1 / growthBase ** (1 / 0.75);

describe('Sigma galaxy deep-zoom anchoring', () => {
  it('unions the in-view nodes into the render set on deep-zoom settle and reverts on zoom-out', async () => {
    vi.useFakeTimers();
    try {
      const { graph, renderers, view, container } = makeAnchorHarness();
      view.mount(container);
      await expect(view.rendererReady()).resolves.toBe(true);
      const renderer = renderers[0]!;

      // Materialized tier shows only the remote cluster.
      view.setVisibility(new Set(['node:c', 'node:d']), new Set(['edge:c-d']));
      const reducer = () => renderer.settings.nodeReducer!;
      expect(reducer()('node:a', graph.getNodeAttributes('node:a')).hidden).toBe(true);
      expect(reducer()('node:c', graph.getNodeAttributes('node:c')).hidden).toBe(false);

      // Deep zoom over the a/b cluster (scale 10 > activation threshold).
      renderer.camera.setState({ x: 0, y: 0, ratio: 0.1 });
      vi.advanceTimersByTime(96);

      expect(reducer()('node:a', graph.getNodeAttributes('node:a')).hidden).toBe(false);
      expect(reducer()('node:b', graph.getNodeAttributes('node:b')).hidden).toBe(false);
      expect(reducer()('node:c', graph.getNodeAttributes('node:c')).hidden).toBe(false);
      // The anchor edge a-b joins the render set (both endpoints effective).
      expect(renderer.settings.edgeReducer!('edge:a-b', graph.getEdgeAttributes('edge:a-b')).hidden)
        .toBe(false);

      // Zoom back out: the materialized set is restored byte-identically.
      renderer.camera.setState({ x: 0, y: 0, ratio: 1 });
      vi.advanceTimersByTime(96);
      expect(reducer()('node:a', graph.getNodeAttributes('node:a')).hidden).toBe(true);
      expect(reducer()('node:b', graph.getNodeAttributes('node:b')).hidden).toBe(true);
      expect(reducer()('node:c', graph.getNodeAttributes('node:c')).hidden).toBe(false);
      expect(renderer.settings.edgeReducer!('edge:a-b', graph.getEdgeAttributes('edge:a-b')).hidden)
        .toBe(true);
      view.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('aims the camera at the nearest node when a deep zoom lands on a true void', async () => {
    vi.useFakeTimers();
    try {
      const { graph, renderers, view, container } = makeAnchorHarness();
      view.mount(container);
      await expect(view.rendererReady()).resolves.toBe(true);
      const renderer = renderers[0]!;

      // Deep zoom into empty space between the clusters.
      renderer.camera.setState({ x: 500, y: 500, ratio: 0.05 });
      vi.advanceTimersByTime(96);

      // The nearest node (node:b at (10, 0) — closer to (500, 500) than
      // node:a) is anchored with its neighbor, and the camera animates to it.
      expect(renderer.camera.animateCalls).toHaveLength(1);
      expect(renderer.camera.animateCalls[0]).toMatchObject({ x: 10, y: 0, angle: 0 });
      const reducer = () => renderer.settings.nodeReducer!;
      expect(reducer()('node:a', graph.getNodeAttributes('node:a')).hidden).toBe(false);
      expect(reducer()('node:b', graph.getNodeAttributes('node:b')).hidden).toBe(false);

      // After the animation settles, the anchor stabilizes (no loop).
      vi.advanceTimersByTime(200);
      expect(renderer.camera.animateCalls).toHaveLength(1);
      expect(reducer()('node:a', graph.getNodeAttributes('node:a')).hidden).toBe(false);
      view.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('grows reducer node sizes with zoom while leaving the overview byte-identical', async () => {
    const { graph, renderers, view, container } = makeAnchorHarness();
    view.mount(container);
    await expect(view.rendererReady()).resolves.toBe(true);
    const renderer = renderers[0]!;
    const reducerFor = () => renderer.settings.nodeReducer!;
    const attributes = graph.getNodeAttributes('node:a');

    const overviewSize = reducerFor()('node:a', { ...attributes }).size!;
    expect(overviewSize).toBeCloseTo(2.8, 8);

    renderer.camera.setState({ ratio: ratioAt(2) });
    const zoomed = reducerFor()('node:a', { ...attributes }).size!;
    // Screen size (size / sqrt(ratio)) doubles at growth factor 2.
    expect(zoomed / Math.sqrt(renderer.camera.state.ratio)).toBeCloseTo(2.8 * 2, 6);
    view.destroy();
  });
});
