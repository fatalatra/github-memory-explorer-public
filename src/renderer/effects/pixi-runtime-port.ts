import type { EffectsRendererPort } from './effects-bridge';
import type { EffectsQualityTier, EffectScene, EffectTick } from './effects-types';

export interface EffectsLayerHostPort extends EffectsRendererPort {
  createCanvas(id: string, options: {
    readonly style: Partial<CSSStyleDeclaration>;
    readonly beforeLayer?: string;
    readonly afterLayer?: string;
  }): HTMLCanvasElement;
  killLayer(id: string): unknown;
  on(event: 'afterRender' | 'resize', handler: () => void): unknown;
  off(event: 'afterRender' | 'resize', handler: () => void): unknown;
}

export interface PixiRuntimePort {
  resize(width: number, height: number, resolution: number): void;
  render(
    scene: EffectScene,
    tick: EffectTick,
    quality: EffectsQualityTier,
    outgoingScene?: EffectScene,
  ): void;
  getDiagnostics(): PixiRuntimeDiagnostics;
  getE2eRenderedAlignment?(): PixiRenderedAlignment;
  destroy(): void;
}

export interface PixiRenderedPoint {
  readonly x: number;
  readonly y: number;
}

export interface PixiRenderedAlignment {
  readonly fields?: readonly {
    readonly x: number;
    readonly y: number;
    readonly alpha: number;
    readonly visible: boolean;
  }[];
  readonly streams: readonly {
    readonly source: PixiRenderedPoint;
    readonly target: PixiRenderedPoint;
    readonly packet: PixiRenderedPoint;
  }[];
}

export interface PixiRuntimeDiagnostics {
  readonly poolCounts: {
    readonly fields: number;
    readonly streams: number;
    readonly ambient: number;
    readonly bursts: number;
  };
  readonly maxCoordinateDriftCssPx: number;
}

export type PixiModuleLoader = () => Promise<typeof import('pixi.js')>;

export interface PixiRuntimeFactory {
  create(canvas: HTMLCanvasElement, options: {
    readonly width: number;
    readonly height: number;
    readonly resolution: number;
  }): Promise<PixiRuntimePort>;
}
