import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { createOrbitPlanetLayer } from '../../src/renderer/graph/orbit-planet-layer';

const snapshot = baseline as SnapshotV2;

function fixture() {
  let cameraRatio = 1;
  let viewportOffset = { x: 400, y: 300 };
  const gradient = { addColorStop: vi.fn() };
  const calls = {
    arc: vi.fn(),
    beginPath: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    lineTo: vi.fn(),
    moveTo: vi.fn(),
    stroke: vi.fn(),
  };
  const context = new Proxy(calls, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      return vi.fn();
    },
    set(target, property, value) {
      Reflect.set(target, property, value);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const canvas = {
    style: {} as CSSStyleDeclaration,
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    setAttribute: vi.fn(),
  } as unknown as HTMLCanvasElement;
  const handlers = new Map<string, () => void>();
  const renderer = {
    createCanvas: vi.fn(() => canvas),
    killLayer: vi.fn(),
    on: vi.fn((name: string, handler: () => void) => handlers.set(name, handler)),
    off: vi.fn((name: string) => handlers.delete(name)),
    getCamera: () => ({ ratio: cameraRatio }),
    getDimensions: () => ({ width: 800, height: 600 }),
    getRenderParams: () => ({ pixelRatio: 1 }),
    graphToViewport: ({ x, y }: { x: number; y: number }) => ({
      x: x / 3 + viewportOffset.x,
      y: y / 3 + viewportOffset.y,
    }),
  };
  return {
    canvas,
    calls,
    handlers,
    renderer,
    setCameraTransform(next: { x: number; y: number; ratio: number }): void {
      viewportOffset = { x: next.x, y: next.y };
      cameraRatio = next.ratio;
    },
  };
}

describe('Orbit camera layer', () => {
  it('creates one pointer-transparent grid and haze canvas behind Sigma geometry', () => {
    const graph = createGraph(snapshot);
    const { canvas, calls, renderer } = fixture();
    const visible = new Set(graph.nodes().filter((id) => {
      const type = graph.getNodeAttribute(id, 'type');
      return type === 'owner' || type === 'domain' || type === 'repository';
    }));
    const layer = createOrbitPlanetLayer(renderer, graph, () => visible);

    expect(renderer.createCanvas).toHaveBeenCalledWith('orbit-planets', expect.objectContaining({
      beforeLayer: 'edges',
    }));
    expect(canvas.style.pointerEvents).toBe('none');
    expect(calls.createRadialGradient).toHaveBeenCalled();
    expect(calls.moveTo).toHaveBeenCalled();
    expect(calls.lineTo).toHaveBeenCalled();
    expect(calls.stroke).toHaveBeenCalled();
    expect(calls.fillRect).toHaveBeenCalled();
    expect(calls.arc).not.toHaveBeenCalled();

    layer.destroy();
    layer.destroy();
    expect(renderer.killLayer).toHaveBeenCalledTimes(1);
  });

  it('redraws its grid and haze through Sigma graphToViewport after camera movement', () => {
    const graph = createGraph(snapshot);
    const { calls, handlers, renderer, setCameraTransform } = fixture();
    const visible = new Set(graph.nodes().filter((id) => graph.getNodeAttribute(id, 'type') === 'repository'));
    const layer = createOrbitPlanetLayer(renderer, graph, () => visible);
    const moveCountBefore = calls.moveTo.mock.calls.length;
    const initialGridPoint = calls.moveTo.mock.calls[0]!;
    const initialHaze = calls.createRadialGradient.mock.calls[
      calls.createRadialGradient.mock.calls.length - 1
    ]!;

    setCameraTransform({ x: 470, y: 260, ratio: 0.5 });
    handlers.get('afterRender')!();

    const refreshedGridPoint = calls.moveTo.mock.calls[moveCountBefore]!;
    const refreshedHaze = calls.createRadialGradient.mock.calls[
      calls.createRadialGradient.mock.calls.length - 1
    ]!;
    expect(refreshedGridPoint).toEqual([initialGridPoint[0] + 70, initialGridPoint[1] - 40]);
    expect(refreshedHaze.slice(0, 5)).toEqual([
      initialHaze[0] + 70,
      initialHaze[1] - 40,
      0,
      initialHaze[3] + 70,
      initialHaze[4] - 40,
    ]);
    expect(refreshedHaze[5]).toBeLessThan(initialHaze[5]);

    layer.destroy();
  });
});
