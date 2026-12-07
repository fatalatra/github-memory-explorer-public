import type { MemoryGraph } from './create-graph';

const LAYER_ID = 'orbit-planets';
const GRID_ALPHA = 'rgba(122, 176, 255, 0.075)';

export interface OrbitPlanetRendererPort {
  createCanvas(id: string, options: {
    style: Partial<CSSStyleDeclaration>;
    afterLayer?: string;
    beforeLayer?: string;
  }): HTMLCanvasElement;
  killLayer(id: string): unknown;
  on(event: string, handler: () => void): unknown;
  off(event: string, handler: () => void): unknown;
  getCamera(): { readonly ratio: number };
  getDimensions(): { width: number; height: number };
  getRenderParams(): { pixelRatio: number };
  graphToViewport(point: { x: number; y: number }): { x: number; y: number };
}

/**
 * Kept under the historical filename to avoid a second renderer surface. This
 * canvas deliberately paints only the camera-aligned Orbit atmosphere; Sigma
 * remains the single renderer and picker for all planet nodes.
 */
export interface OrbitPlanetLayer {
  redraw(): void;
  destroy(): void;
}

interface OrbitBounds {
  readonly minimumX: number;
  readonly maximumX: number;
  readonly minimumY: number;
  readonly maximumY: number;
}

function paddedBounds(graph: MemoryGraph, visibleIds: ReadonlySet<string>): OrbitBounds | undefined {
  const points = [...visibleIds]
    .filter((nodeId) => graph.hasNode(nodeId))
    .map((nodeId) => graph.getNodeAttributes(nodeId));
  if (points.length === 0) return undefined;
  const minimumX = Math.min(...points.map((point) => point.x));
  const maximumX = Math.max(...points.map((point) => point.x));
  const minimumY = Math.min(...points.map((point) => point.y));
  const maximumY = Math.max(...points.map((point) => point.y));
  const span = Math.max(maximumX - minimumX, maximumY - minimumY, 1);
  const padding = span * 0.25;
  return {
    minimumX: minimumX - padding,
    maximumX: maximumX + padding,
    minimumY: minimumY - padding,
    maximumY: maximumY + padding,
  };
}

function gridStep(bounds: OrbitBounds): number {
  const span = Math.max(bounds.maximumX - bounds.minimumX, bounds.maximumY - bounds.minimumY, 1);
  const raw = span / 9;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  return magnitude * (normalized >= 5 ? 5 : normalized >= 2 ? 2 : 1);
}

function firstGridLine(value: number, step: number): number {
  return Math.floor(value / step) * step;
}

export function createOrbitPlanetLayer(
  renderer: OrbitPlanetRendererPort,
  graph: MemoryGraph,
  getVisible: () => ReadonlySet<string>,
): OrbitPlanetLayer {
  const canvas = renderer.createCanvas(LAYER_ID, {
    beforeLayer: 'edges',
    style: {
      inset: '0',
      pointerEvents: 'none',
      position: 'absolute',
      zIndex: '0',
    },
  });
  canvas.style.pointerEvents = 'none';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.setAttribute('data-orbit-camera-layer', 'true');
  const context = canvas.getContext('2d');
  if (context === null) {
    renderer.killLayer(LAYER_ID);
    throw new Error('Canvas 2D is unavailable for the Orbit camera layer');
  }
  let destroyed = false;

  const drawGrid = (bounds: OrbitBounds): void => {
    const step = gridStep(bounds);
    context.beginPath();
    for (let x = firstGridLine(bounds.minimumX, step); x <= bounds.maximumX + step; x += step) {
      const from = renderer.graphToViewport({ x, y: bounds.minimumY });
      const to = renderer.graphToViewport({ x, y: bounds.maximumY });
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
    }
    for (let y = firstGridLine(bounds.minimumY, step); y <= bounds.maximumY + step; y += step) {
      const from = renderer.graphToViewport({ x: bounds.minimumX, y });
      const to = renderer.graphToViewport({ x: bounds.maximumX, y });
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
    }
    context.strokeStyle = GRID_ALPHA;
    context.lineWidth = 1;
    context.stroke();
  };

  const draw = (): void => {
    if (destroyed) return;
    const { width, height } = renderer.getDimensions();
    context.clearRect(0, 0, width, height);
    const bounds = paddedBounds(graph, getVisible());
    if (bounds === undefined) return;
    drawGrid(bounds);

    // graphToViewport carries Sigma's full pan/zoom/rotation matrix. The
    // camera ratio only controls the haze intensity; it never creates a node
    // geometry that could diverge from Sigma's draw and picking radius.
    const anchor = renderer.graphToViewport({
      x: (bounds.minimumX + bounds.maximumX) / 2,
      y: (bounds.minimumY + bounds.maximumY) / 2,
    });
    const cameraRatio = Math.max(renderer.getCamera().ratio, 0.001);
    const haze = context.createRadialGradient(
      anchor.x,
      anchor.y,
      0,
      anchor.x,
      anchor.y,
      Math.max(width, height) * (0.5 + Math.min(0.35, cameraRatio * 0.1)),
    );
    haze.addColorStop(0, 'rgba(70, 118, 204, 0.10)');
    haze.addColorStop(0.55, 'rgba(30, 72, 146, 0.035)');
    haze.addColorStop(1, 'rgba(7, 12, 24, 0)');
    context.fillStyle = haze;
    context.fillRect(0, 0, width, height);
  };

  const resize = (): void => {
    if (destroyed) return;
    const { width, height } = renderer.getDimensions();
    const pixelRatio = Math.max(1, renderer.getRenderParams().pixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * pixelRatio));
    canvas.height = Math.max(1, Math.round(height * pixelRatio));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    draw();
  };

  renderer.on('afterRender', draw);
  renderer.on('resize', resize);
  resize();

  return Object.freeze({
    redraw: draw,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      renderer.off('afterRender', draw);
      renderer.off('resize', resize);
      renderer.killLayer(LAYER_ID);
    },
  });
}
