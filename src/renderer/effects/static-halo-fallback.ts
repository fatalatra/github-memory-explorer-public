import type { MemoryGraph } from '../graph/create-graph';
import type { GraphInteractionState } from '../graph/graph-view';

const HALO_LAYER_ID = 'memory-domain-halos';
const DOMAIN_COLORS = Object.freeze([
  'rgba(201, 136, 106, 0.22)',
  'rgba(109, 143, 166, 0.20)',
  'rgba(122, 154, 134, 0.20)',
  'rgba(138, 120, 150, 0.20)',
]);

export interface HaloRendererPort {
  createCanvas(id: string, options: {
    style: Partial<CSSStyleDeclaration>;
    beforeLayer?: string;
    afterLayer?: string;
  }): HTMLCanvasElement;
  killLayer(id: string): unknown;
  on(event: string, handler: (payload?: unknown) => void): unknown;
  off(event: string, handler: (payload?: unknown) => void): unknown;
  getDimensions(): { width: number; height: number };
  getRenderParams(): { pixelRatio: number };
  graphToViewport(point: { x: number; y: number }): { x: number; y: number };
  scaleSize(size: number): number;
}

export interface StaticHaloFallback {
  readonly visible: boolean;
  show(options?: { immediate?: boolean }): void;
  hide(options?: { immediate?: boolean }): void;
  redraw(): void;
  destroy(): void;
}

export type HaloLayer = StaticHaloFallback;
export type HaloLayerFactory = (
  renderer: HaloRendererPort,
  graph: MemoryGraph,
  getVisible: () => ReadonlySet<string>,
  getInteraction: () => GraphInteractionState,
) => StaticHaloFallback;

function stableColorIndex(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  return hash % DOMAIN_COLORS.length;
}

export class CanvasHaloLayer implements StaticHaloFallback {
  readonly #renderer: HaloRendererPort;
  readonly #graph: MemoryGraph;
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #getVisible: () => ReadonlySet<string>;
  readonly #getInteraction: () => GraphInteractionState;
  #destroyed = false;
  #visible = true;

  constructor(renderer: HaloRendererPort, graph: MemoryGraph, getVisible: () => ReadonlySet<string>, getInteraction: () => GraphInteractionState) {
    this.#renderer = renderer;
    this.#graph = graph;
    this.#getVisible = getVisible;
    this.#getInteraction = getInteraction;
    this.#canvas = renderer.createCanvas(HALO_LAYER_ID, {
      beforeLayer: 'edges',
      style: { inset: '0', opacity: '1', pointerEvents: 'none', position: 'absolute', visibility: 'visible' },
    });
    const context = this.#canvas.getContext('2d');
    if (!context) {
      renderer.killLayer(HALO_LAYER_ID);
      throw new Error('Canvas 2D is unavailable for the graph halo layer');
    }
    this.#context = context;
    this.#renderer.on('afterRender', this.#draw);
    this.#renderer.on('resize', this.#resize);
    this.#resize();
  }

  get visible(): boolean { return this.#visible; }

  show(options?: { immediate?: boolean }): void {
    if (this.#destroyed) return;
    this.#visible = true;
    this.#canvas.style.transition = options?.immediate ? 'none' : '';
    this.#canvas.style.visibility = 'visible';
    this.#canvas.style.opacity = '1';
    this.#draw();
  }

  hide(options?: { immediate?: boolean }): void {
    if (this.#destroyed) return;
    this.#visible = false;
    this.#canvas.style.transition = options?.immediate ? 'none' : '';
    if (options?.immediate) {
      this.#canvas.style.visibility = 'hidden';
    }
    this.#canvas.style.opacity = '0';
  }

  redraw(): void { this.#draw(); }

  readonly #resize = (): void => {
    if (this.#destroyed) return;
    const { width, height } = this.#renderer.getDimensions();
    const pixelRatio = this.#renderer.getRenderParams().pixelRatio || 1;
    const targetWidth = Math.max(1, Math.round(width * pixelRatio));
    const targetHeight = Math.max(1, Math.round(height * pixelRatio));
    if (this.#canvas.width !== targetWidth) this.#canvas.width = targetWidth;
    if (this.#canvas.height !== targetHeight) this.#canvas.height = targetHeight;
    this.#canvas.style.width = `${width}px`;
    this.#canvas.style.height = `${height}px`;
    this.#context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    this.#draw();
  };

  readonly #draw = (): void => {
    if (this.#destroyed) return;
    const { width, height } = this.#renderer.getDimensions();
    this.#context.clearRect(0, 0, width, height);
    this.#drawDomainContours();
    this.#drawSelectedHalo();
  };

  #drawDomainContours(): void {
    const groups = new Map<string, Array<{ x: number; y: number }>>();
    for (const nodeId of this.#getVisible()) {
      if (!this.#graph.hasNode(nodeId)) continue;
      const attributes = this.#graph.getNodeAttributes(nodeId);
      const domainId = attributes.type === 'domain' ? attributes.id : attributes.domainId;
      if (!domainId) continue;
      const values = groups.get(domainId) ?? [];
      values.push(this.#renderer.graphToViewport({ x: attributes.x, y: attributes.y }));
      groups.set(domainId, values);
    }
    this.#context.save();
    this.#context.lineWidth = 1.1;
    for (const [domainId, points] of groups) {
      const minimumX = Math.min(...points.map((point) => point.x));
      const maximumX = Math.max(...points.map((point) => point.x));
      const minimumY = Math.min(...points.map((point) => point.y));
      const maximumY = Math.max(...points.map((point) => point.y));
      const centerX = (minimumX + maximumX) / 2;
      const centerY = (minimumY + maximumY) / 2;
      const radiusX = Math.max(28, (maximumX - minimumX) / 2 + 32);
      const radiusY = Math.max(28, (maximumY - minimumY) / 2 + 32);
      const color = DOMAIN_COLORS[stableColorIndex(domainId)];
      this.#context.beginPath();
      this.#context.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
      this.#context.strokeStyle = color;
      this.#context.shadowColor = color;
      this.#context.shadowBlur = 4;
      this.#context.stroke();
    }
    this.#context.restore();
  }

  #drawSelectedHalo(): void {
    const selectedId = this.#getInteraction().selectedEntityId;
    if (!selectedId || !this.#getVisible().has(selectedId) || !this.#graph.hasNode(selectedId)) return;
    const attributes = this.#graph.getNodeAttributes(selectedId);
    const point = this.#renderer.graphToViewport({ x: attributes.x, y: attributes.y });
    const radius = Math.max(14, this.#renderer.scaleSize(attributes.size) + 10);
    const gradient = this.#context.createRadialGradient(point.x, point.y, radius * 0.55, point.x, point.y, radius * 1.85);
    gradient.addColorStop(0, 'rgba(201, 160, 106, 0.22)');
    gradient.addColorStop(0.55, 'rgba(201, 160, 106, 0.08)');
    gradient.addColorStop(1, 'rgba(201, 160, 106, 0)');
    this.#context.save();
    this.#context.fillStyle = gradient;
    this.#context.beginPath();
    this.#context.arc(point.x, point.y, radius * 1.85, 0, Math.PI * 2);
    this.#context.fill();
    this.#context.strokeStyle = 'rgba(201, 160, 106, 0.72)';
    this.#context.lineWidth = 1.5;
    this.#context.beginPath();
    this.#context.arc(point.x, point.y, radius, 0, Math.PI * 2);
    this.#context.stroke();
    this.#context.restore();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#renderer.off('afterRender', this.#draw);
    this.#renderer.off('resize', this.#resize);
    this.#renderer.killLayer(HALO_LAYER_ID);
  }
}

export const createCanvasHaloLayer: HaloLayerFactory = (renderer, graph, getVisible, getInteraction) => (
  new CanvasHaloLayer(renderer, graph, getVisible, getInteraction)
);
