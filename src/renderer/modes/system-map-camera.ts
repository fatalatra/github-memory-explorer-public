import type { LayoutName } from '../../shared/contracts';
import type { GraphEffectsState } from '../effects/effects-types';
import { RafCameraPublisher, type RenderCameraState } from '../graph/camera-contract';
import { resolveSemanticTier, type SemanticTier } from '../graph/semantic-lod';
import type {
  GraphInteractionState,
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
  LayoutTransitionObserver,
  PrioritizedLabelIds,
} from '../graph/graph-view';
import {
  systemMapDetailLevel,
  type SystemMapDetailLevel,
  type SystemMapLayout,
} from './system-map-layout';

export const SYSTEM_MAP_MIN_SCALE = 0.24;
export const SYSTEM_MAP_MAX_SCALE = 2.6;

export interface SystemMapCameraSnapshot {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly userControlled: boolean;
  readonly focusedEntityId?: string;
}

export interface SystemMapCameraBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SystemMapViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface SystemMapGraphViewOptions {
  readonly reducedMotion: boolean;
  readonly initialCamera?: SystemMapCameraSnapshot;
  readonly onCameraRatioChange?: (ratio: number) => void;
  readonly onCameraStateChange?: (state: SystemMapCameraSnapshot) => void;
  readonly onDetailLevelChange?: (level: SystemMapDetailLevel) => void;
  readonly onSemanticTierChange?: (tier: SemanticTier) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function fitSystemMapCamera(
  bounds: SystemMapCameraBounds,
  viewport: SystemMapViewportSize,
): SystemMapCameraSnapshot {
  const padding = 48;
  const width = Math.max(1, viewport.width - padding * 2);
  const height = Math.max(1, viewport.height - padding * 2);
  const scale = clamp(Math.min(width / bounds.width, height / bounds.height), SYSTEM_MAP_MIN_SCALE, SYSTEM_MAP_MAX_SCALE);
  return Object.freeze({
    x: viewport.width / 2 - (bounds.x + bounds.width / 2) * scale,
    y: viewport.height / 2 - (bounds.y + bounds.height / 2) * scale,
    scale,
    userControlled: false,
  });
}

export function clampSystemMapCamera(
  camera: SystemMapCameraSnapshot,
  bounds: SystemMapCameraBounds,
  viewport: SystemMapViewportSize,
): SystemMapCameraSnapshot {
  const scale = clamp(camera.scale, SYSTEM_MAP_MIN_SCALE, SYSTEM_MAP_MAX_SCALE);
  const visibleFraction = 0.15;
  const minX = visibleFraction * viewport.width - (bounds.x + bounds.width) * scale;
  const maxX = (1 - visibleFraction) * viewport.width - bounds.x * scale;
  const minY = visibleFraction * viewport.height - (bounds.y + bounds.height) * scale;
  const maxY = (1 - visibleFraction) * viewport.height - bounds.y * scale;
  return Object.freeze({
    ...camera,
    x: clamp(camera.x, Math.min(minX, maxX), Math.max(minX, maxX)),
    y: clamp(camera.y, Math.min(minY, maxY), Math.max(minY, maxY)),
    scale,
  });
}

export function zoomSystemMapCameraAt(
  camera: SystemMapCameraSnapshot,
  factor: number,
  screenPoint: { readonly x: number; readonly y: number },
): SystemMapCameraSnapshot {
  if (!Number.isFinite(factor) || factor <= 0) throw new TypeError('zoom factor must be positive and finite');
  const scale = clamp(camera.scale * factor, SYSTEM_MAP_MIN_SCALE, SYSTEM_MAP_MAX_SCALE);
  const worldX = (screenPoint.x - camera.x) / camera.scale;
  const worldY = (screenPoint.y - camera.y) / camera.scale;
  return Object.freeze({
    x: screenPoint.x - worldX * scale,
    y: screenPoint.y - worldY * scale,
    scale,
    userControlled: true,
    focusedEntityId: undefined,
  });
}

function viewportSize(container: HTMLElement): SystemMapViewportSize {
  const rect = container.getBoundingClientRect();
  return { width: Math.max(rect.width, 1), height: Math.max(rect.height, 1) };
}

export class SystemMapGraphView implements GraphView {
  #container: HTMLElement | undefined;
  #world: SVGElement | HTMLElement | undefined;
  #layout: SystemMapLayout | undefined;
  #generation = 0;
  #state: SystemMapCameraSnapshot;
  #options: SystemMapGraphViewOptions;
  #drag: { pointerId: number; x: number; y: number; camera: SystemMapCameraSnapshot } | undefined;
  #frame: number | undefined;
  #preserveInitialCamera: boolean;
  #resizeObserver: ResizeObserver | undefined;
  #semanticTier: SemanticTier;
  #cameraPublisher: RafCameraPublisher;
  #boundWheel = (event: WheelEvent) => this.#onWheel(event);
  #boundPointerDown = (event: PointerEvent) => this.#onPointerDown(event);
  #boundPointerMove = (event: PointerEvent) => this.#onPointerMove(event);
  #boundPointerUp = (event: PointerEvent) => this.#onPointerUp(event);

  constructor(options: SystemMapGraphViewOptions) {
    this.#options = options;
    this.#state = Object.freeze(options.initialCamera ?? {
      x: 0,
      y: 0,
      scale: 1,
      userControlled: false,
    });
    this.#preserveInitialCamera = options.initialCamera?.userControlled === true;
    this.#semanticTier = resolveSemanticTier(this.#state.scale);
    this.#cameraPublisher = new RafCameraPublisher((camera) => this.#publishCamera(camera), (callback) => {
      if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
      callback(0);
      return 0;
    });
  }

  mount(container: HTMLElement): void {
    this.#container = container;
    this.#world = container.querySelector<SVGElement | HTMLElement>('[data-system-map-world]') ?? undefined;
    container.addEventListener('wheel', this.#boundWheel, { passive: false });
    container.addEventListener('pointerdown', this.#boundPointerDown);
    container.addEventListener('pointermove', this.#boundPointerMove);
    container.addEventListener('pointerup', this.#boundPointerUp);
    container.addEventListener('pointercancel', this.#boundPointerUp);
    if (typeof ResizeObserver !== 'undefined') {
      this.#resizeObserver = new ResizeObserver(() => {
        if (this.#layout === undefined || this.#container === undefined) return;
        if (this.#state.userControlled) {
          this.#state = clampSystemMapCamera(this.#state, this.#layout.bounds, viewportSize(this.#container));
          this.#apply();
        } else {
          void this.fit();
        }
      });
      this.#resizeObserver.observe(container);
    }
    this.#apply();
  }

  setLayout(layout: SystemMapLayout, generation: number): void {
    const hadLayout = this.#layout !== undefined;
    const focusedStillExists = this.#state.focusedEntityId === undefined
      || layout.nodeById[this.#state.focusedEntityId] !== undefined;
    this.#layout = layout;
    this.#generation = generation;
    if ((!hadLayout && !this.#preserveInitialCamera) || !this.#state.userControlled || !focusedStillExists) void this.fit();
    else this.#apply();
    this.#preserveInitialCamera = false;
  }

  setVisibility(nodeIds: ReadonlySet<string>): void {
    this.#container?.querySelectorAll<HTMLElement>('[data-system-node-id]').forEach((node) => {
      node.dataset.systemVisible = nodeIds.has(node.dataset.systemNodeId ?? '') ? 'true' : 'false';
    });
  }

  setInteraction(_state: GraphInteractionState): void {
    // Selection and hover are rendered from ExplorerStore; the camera only owns navigation.
  }

  setEffectsState(_state: GraphEffectsState): void {
    // System Map has no Sigma/Pixi presentation layer.
  }

  setPrioritizedLabels(_nodeIds?: PrioritizedLabelIds): void {
    // Label priority is part of the immutable System Map model.
  }

  async transitionTo(
    layout: LayoutName,
    reducedMotion: boolean,
    observer?: LayoutTransitionObserver,
  ): Promise<void> {
    const startedAt = performance.now();
    const boundary: LayoutTransitionBoundary = {
      layout,
      generation: this.#generation,
      reducedMotion,
      animated: false,
      startedAt,
    };
    observer?.onStart?.(boundary);
    const settled: LayoutSettledBoundary = { ...boundary, settledAt: performance.now(), duration: 0 };
    observer?.onSettled?.(settled);
  }

  async focusEntity(id: string): Promise<void> {
    const layoutNode = this.#layout?.nodeById[id];
    if (layoutNode === undefined || this.#container === undefined || this.#layout === undefined) return;
    const viewport = viewportSize(this.#container);
    const scale = Math.max(1.55, this.#state.scale);
    this.#state = clampSystemMapCamera({
      x: viewport.width / 2 - layoutNode.x * scale,
      y: viewport.height / 2 - layoutNode.y * scale,
      scale,
      userControlled: true,
      focusedEntityId: id,
    }, this.#layout.bounds, viewport);
    this.#apply();
  }

  async fit(): Promise<void> {
    if (this.#container === undefined || this.#layout === undefined) return;
    this.#state = fitSystemMapCamera(this.#layout.fitBounds, viewportSize(this.#container));
    this.#apply();
  }

  async zoomBy(factor: number): Promise<void> {
    if (this.#container === undefined || this.#layout === undefined) return;
    const viewport = viewportSize(this.#container);
    this.#state = clampSystemMapCamera(
      zoomSystemMapCameraAt(this.#state, factor, {
        x: viewport.width / 2,
        y: viewport.height / 2,
      }),
      this.#layout.bounds,
      viewport,
    );
    this.#apply();
  }

  async reset(): Promise<void> {
    if (this.#container === undefined || this.#layout === undefined) return;
    const viewport = viewportSize(this.#container);
    const scale = 1;
    this.#state = clampSystemMapCamera({
      x: viewport.width / 2 - (this.#layout.bounds.x + this.#layout.bounds.width / 2) * scale,
      y: viewport.height / 2 - (this.#layout.bounds.y + this.#layout.bounds.height / 2) * scale,
      scale,
      userControlled: false,
      focusedEntityId: undefined,
    }, this.#layout.bounds, viewport);
    this.#apply();
  }

  /** Capture the last user transform before a mode unmount tears down the view. */
  currentCameraState(): SystemMapCameraSnapshot {
    return this.#state;
  }

  destroy(): void {
    if (this.#container === undefined) return;
    this.#container.removeEventListener('wheel', this.#boundWheel);
    this.#container.removeEventListener('pointerdown', this.#boundPointerDown);
    this.#container.removeEventListener('pointermove', this.#boundPointerMove);
    this.#container.removeEventListener('pointerup', this.#boundPointerUp);
    this.#container.removeEventListener('pointercancel', this.#boundPointerUp);
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = undefined;
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#container = undefined;
    this.#world = undefined;
    this.#layout = undefined;
  }

  #onWheel(event: WheelEvent): void {
    if (this.#container === undefined || this.#layout === undefined) return;
    event.preventDefault();
    const rect = this.#container.getBoundingClientRect();
    const point = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    this.#state = clampSystemMapCamera(
      zoomSystemMapCameraAt(this.#state, event.deltaY < 0 ? 1.12 : 0.89, point),
      this.#layout.bounds,
      viewportSize(this.#container),
    );
    this.#apply();
  }

  #onPointerDown(event: PointerEvent): void {
    if (this.#container === undefined || (event.target as Element | null)?.closest('[data-system-node-id]')) return;
    this.#drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, camera: this.#state };
    this.#container.setPointerCapture(event.pointerId);
  }

  #onPointerMove(event: PointerEvent): void {
    if (this.#drag === undefined || this.#container === undefined || this.#layout === undefined) return;
    const rect = this.#container.getBoundingClientRect();
    const next = {
      ...this.#drag.camera,
      x: this.#drag.camera.x + (event.clientX - this.#drag.x),
      y: this.#drag.camera.y + (event.clientY - this.#drag.y),
      userControlled: true,
      focusedEntityId: undefined,
    };
    this.#state = clampSystemMapCamera(next, this.#layout.bounds, { width: rect.width, height: rect.height });
    this.#apply();
  }

  #onPointerUp(event: PointerEvent): void {
    if (this.#drag?.pointerId === event.pointerId) this.#drag = undefined;
  }

  #apply(): void {
    if (this.#world === undefined || this.#container === undefined) return;
    // This is an imperative persistence ref in App, not a React render trigger.
    // Persist it before the next frame so a mode switch cannot lose a user zoom.
    this.#options.onCameraStateChange?.(this.#state);
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      this.#frame = undefined;
      if (this.#world === undefined) return;
      if (this.#world instanceof HTMLElement && this.#world.dataset.systemMapPixiWorld === 'true') {
        this.#world.dispatchEvent(new CustomEvent<SystemMapCameraSnapshot>('gme:system-map-camera', {
          detail: this.#state,
        }));
      } else {
        this.#world.style.transform = `translate(${this.#state.x}px, ${this.#state.y}px) scale(${this.#state.scale})`;
      }
      const level = systemMapDetailLevel(this.#state.scale);
      this.#container?.setAttribute('data-system-map-detail', level);
      this.#container?.setAttribute('data-system-map-scale', this.#state.scale.toFixed(3));
      const map = this.#container?.querySelector<HTMLElement>('[data-system-map-viewport]');
      map?.setAttribute('data-system-map-detail', level);
      map?.setAttribute('data-system-map-scale', this.#state.scale.toFixed(3));
      this.#options.onDetailLevelChange?.(level);
      this.#cameraPublisher.offer(this.#state);
    });
  }

  #publishCamera(camera: RenderCameraState): void {
    const state = this.#state;
    if (camera.x !== state.x || camera.y !== state.y || camera.scale !== state.scale) return;
    this.#options.onCameraRatioChange?.(1 / state.scale);
    this.#options.onCameraStateChange?.(state);
    const nextTier = resolveSemanticTier(state.scale, this.#semanticTier);
    if (nextTier === this.#semanticTier) return;
    this.#semanticTier = nextTier;
    this.#options.onSemanticTierChange?.(nextTier);
  }
}
