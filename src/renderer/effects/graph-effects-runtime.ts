import type { EffectsQualityPreference } from '../../shared/contracts';
import type { MemoryGraph } from '../graph/create-graph';
import type {
  GraphInteractionState,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
} from '../graph/graph-view';
import type { SigmaRendererPort } from '../graph/sigma-graph-view';
import {
  createAdaptiveQualityController,
  type AdaptiveQualityControllerPort,
} from './adaptive-quality-controller';
import {
  createEffectsBridge,
  type EffectsBridgeFactory,
  type EffectsBridgePort,
} from './effects-bridge';
import type {
  EffectsDiagnostics,
  EffectsQualityTier,
  GraphEffectsState,
  PixiEffectsStatus,
} from './effects-types';
import { CAMERA_IDLE_MS, MODE_EFFECT_PROFILES } from './mode-effect-profile';
import {
  createMotionDirector,
  type EffectFrameScheduler,
  type MotionDirectorPort,
  type MotionRenderResult,
} from './motion-director';
import {
  createPixiEffectsLayer,
  type PixiEffectsLayerPort,
} from './pixi-effects-layer';
import { createPixiRuntimeFactory } from './pixi-runtime';
import {
  createCanvasHaloLayer,
  type HaloLayerFactory,
  type StaticHaloFallback,
} from './static-halo-fallback';

export interface GraphEffectsRuntimePort {
  initialize(): Promise<void>;
  setView(state: GraphEffectsState, visibleNodeIds: ReadonlySet<string>): void;
  setInteraction(state: GraphInteractionState): void;
  transitionStarted(boundary: LayoutTransitionBoundary): void;
  transitionSettled(boundary: LayoutSettledBoundary): void;
  cameraChanged(): void;
  sigmaRendered(): void;
  resized(): void;
  setDocumentVisible(visible: boolean): void;
  destroy(): void;
}

export interface GraphEffectsRuntimeOptions {
  readonly renderer: SigmaRendererPort;
  readonly graph: MemoryGraph;
  readonly initialView: GraphEffectsState;
  readonly getVisible: () => ReadonlySet<string>;
  readonly getInteraction: () => GraphInteractionState;
  readonly scheduler: EffectFrameScheduler;
  readonly onDiagnostics?: (value: EffectsDiagnostics) => void;
}

export interface LongTaskObserverPort {
  setActive(active: boolean): void;
  disconnect(): void;
}

type QualityFactory = (
  preference: EffectsQualityPreference,
  now: () => number,
) => AdaptiveQualityControllerPort;
type LayerFactory = (
  onStatusChange: (status: PixiEffectsStatus) => void,
  bridge: EffectsBridgePort,
) => PixiEffectsLayerPort;

export interface GraphEffectsRuntimeDependencies {
  readonly createBridge?: EffectsBridgeFactory;
  readonly createFallback?: HaloLayerFactory;
  readonly createLayer?: LayerFactory;
  readonly createQuality?: QualityFactory;
  readonly createLongTaskObserver?: (
    onLongTask: (duration: number, timestamp: number) => void,
  ) => LongTaskObserverPort;
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function interactionsEqual(left: GraphInteractionState, right: GraphInteractionState): boolean {
  return left.selectedEntityId === right.selectedEntityId
    && left.hoveredEntityId === right.hoveredEntityId;
}

function temporalEqual(left: GraphEffectsState['temporal'], right: GraphEffectsState['temporal']): boolean {
  return left.playhead === right.playhead
    && left.isPlaying === right.isPlaying
    && left.playbackRate === right.playbackRate
    && stringArraysEqual(left.activeEntityIds, right.activeEntityIds)
    && stringArraysEqual(left.futureEntityIds, right.futureEntityIds);
}

function viewsEqual(left: GraphEffectsState, right: GraphEffectsState): boolean {
  return left.snapshotGeneration === right.snapshotGeneration
    && left.mode === right.mode
    && left.qualityPreference === right.qualityPreference
    && left.reducedMotion === right.reducedMotion
    && stringArraysEqual(left.prioritizedEdgeIds, right.prioritizedEdgeIds)
    && temporalEqual(left.temporal, right.temporal);
}

function diagnosticsEqual(left: EffectsDiagnostics | undefined, right: EffectsDiagnostics): boolean {
  return left !== undefined
    && left.preference === right.preference
    && left.tier === right.tier
    && left.status === right.status
    && left.motionState === right.motionState
    && left.fieldCount === right.fieldCount
    && left.streamCount === right.streamCount
    && left.ambientSpriteCount === right.ambientSpriteCount
    && left.burstCount === right.burstCount
    && left.activeRafCount === right.activeRafCount
    && left.errorCount === right.errorCount
    && left.maxCoordinateDriftCssPx === right.maxCoordinateDriftCssPx;
}

function createBrowserLongTaskObserver(
  onLongTask: (duration: number, timestamp: number) => void,
): LongTaskObserverPort {
  let observer: PerformanceObserver | undefined;
  let active = false;
  return {
    setActive(nextActive): void {
      if (active === nextActive) return;
      active = nextActive;
      if (!active) {
        observer?.disconnect();
        observer = undefined;
        return;
      }
      if (typeof PerformanceObserver === 'undefined') return;
      try {
        observer = new PerformanceObserver((list) => {
          if (!active) return;
          for (const entry of list.getEntries()) onLongTask(entry.duration, entry.startTime);
        });
        observer.observe({ entryTypes: ['longtask'] });
      } catch {
        observer?.disconnect();
        observer = undefined;
      }
    },
    disconnect(): void {
      active = false;
      observer?.disconnect();
      observer = undefined;
    },
  };
}

export class GraphEffectsRuntime implements GraphEffectsRuntimePort {
  readonly #options: GraphEffectsRuntimeOptions;
  readonly #bridge: EffectsBridgePort;
  readonly #fallback: StaticHaloFallback;
  readonly #layer: PixiEffectsLayerPort;
  readonly #quality: AdaptiveQualityControllerPort;
  readonly #motion: MotionDirectorPort;
  readonly #longTasks: LongTaskObserverPort;
  readonly #unsubscribeQuality: () => void;
  #view: GraphEffectsState;
  #visible: ReadonlySet<string>;
  #interaction: GraphInteractionState;
  #lastCameraChangedAt = Number.NEGATIVE_INFINITY;
  #lastDiagnostics: EffectsDiagnostics | undefined;
  #tier: EffectsQualityTier;
  #status: PixiEffectsStatus = 'unmounted';
  #errorCount = 0;
  #documentVisible = true;
  #disabled = false;
  #destroyed = false;

  constructor(options: GraphEffectsRuntimeOptions, dependencies: GraphEffectsRuntimeDependencies = {}) {
    this.#options = options;
    this.#view = options.initialView;
    this.#visible = new Set(options.getVisible());
    this.#interaction = Object.freeze({ ...options.getInteraction() });
    const bridgeFactory = dependencies.createBridge ?? createEffectsBridge;
    this.#bridge = bridgeFactory(
      options.graph,
      options.renderer,
      {
        snapshotGeneration: this.#view.snapshotGeneration,
        mode: this.#view.mode,
        visibleNodeIds: this.#visible,
        prioritizedEdgeIds: this.#view.prioritizedEdgeIds,
        reducedMotion: this.#view.reducedMotion,
      },
      { now: options.scheduler.now },
    );
    this.#bridge.setInteraction(this.#interaction);
    this.#bridge.setTemporal(this.#view.temporal);
    this.#fallback = (dependencies.createFallback ?? createCanvasHaloLayer)(
      options.renderer,
      options.graph,
      options.getVisible,
      options.getInteraction,
    );
    this.#quality = (dependencies.createQuality ?? ((preference, now) => createAdaptiveQualityController({
      initialPreference: preference,
      now,
    })))(this.#view.qualityPreference, options.scheduler.now);
    this.#tier = this.#quality.tier;
    this.#layer = (dependencies.createLayer ?? ((onStatusChange, bridge) => createPixiEffectsLayer({
      runtimeFactory: createPixiRuntimeFactory(),
      profiles: MODE_EFFECT_PROFILES,
      isCurrent: bridge.isCurrent,
      onStatusChange,
    })))(this.#handleLayerStatus, this.#bridge);
    this.#longTasks = (dependencies.createLongTaskObserver ?? createBrowserLongTaskObserver)(
      (duration, timestamp) => this.#quality.recordLongTask(duration, timestamp),
    );
    this.#motion = createMotionDirector(options.scheduler, { renderFrame: this.#renderFrame });
    this.#motion.setReducedMotion(this.#view.reducedMotion);
    this.#unsubscribeQuality = this.#quality.subscribe(this.#handleTierChange);
    this.#quality.setEffectsActive(false);
  }

  async initialize(): Promise<void> {
    if (this.#destroyed) return;
    try {
      await this.#layer.mount(this.#options.renderer);
      if (this.#destroyed || this.#disabled) return;
      this.#layer.setQuality(this.#tier);
      this.#motion.invalidate('state');
    } catch {
      this.#disableEffectsOnce('initialization');
    }
  }

  setView(state: GraphEffectsState, visibleNodeIds: ReadonlySet<string>): void {
    if (this.#destroyed) return;
    const stateChanged = !viewsEqual(this.#view, state);
    const visibilityChanged = !setsEqual(this.#visible, visibleNodeIds);
    if (!stateChanged && !visibilityChanged) return;
    const preferenceChanged = this.#view.qualityPreference !== state.qualityPreference;
    const reducedChanged = this.#view.reducedMotion !== state.reducedMotion;
    this.#view = state;
    this.#visible = new Set(visibleNodeIds);
    this.#bridge.setView({
      snapshotGeneration: state.snapshotGeneration,
      mode: state.mode,
      visibleNodeIds,
      prioritizedEdgeIds: state.prioritizedEdgeIds,
      reducedMotion: state.reducedMotion,
    });
    this.#bridge.setTemporal(state.temporal);
    if (preferenceChanged) this.#quality.setPreference(state.qualityPreference);
    if (reducedChanged) this.#motion.setReducedMotion(state.reducedMotion);
    this.#fallback.redraw();
    this.#motion.invalidate('state');
  }

  setInteraction(state: GraphInteractionState): void {
    if (this.#destroyed || interactionsEqual(this.#interaction, state)) return;
    this.#interaction = Object.freeze({ ...state });
    this.#bridge.setInteraction(state);
    this.#fallback.redraw();
    this.#motion.invalidate('state');
  }

  transitionStarted(boundary: LayoutTransitionBoundary): void {
    if (this.#destroyed) return;
    this.#bridge.setTransition(boundary);
    this.#motion.setTransitioning(boundary.animated && !boundary.reducedMotion);
    this.#motion.invalidate('transition');
  }

  transitionSettled(boundary: LayoutSettledBoundary): void {
    if (this.#destroyed) return;
    this.#bridge.setTransition(boundary);
    this.#motion.setTransitioning(false);
    this.#motion.invalidate('transition');
  }

  cameraChanged(): void {
    if (this.#destroyed) return;
    this.#lastCameraChangedAt = this.#options.scheduler.now();
    this.#motion.invalidate('camera');
  }

  sigmaRendered(): void {
    if (!this.#destroyed) this.#motion.invalidate('state');
  }

  resized(): void {
    if (this.#destroyed) return;
    this.#fallback.redraw();
    this.#motion.invalidate('resize');
  }

  setDocumentVisible(visible: boolean): void {
    if (this.#destroyed) return;
    this.#documentVisible = visible;
    this.#motion.setDocumentVisible(visible);
    if (visible) this.#layer.resume();
    else this.#layer.pause();
    const effectsActive = visible && !this.#disabled && this.#status === 'ready';
    this.#quality.setEffectsActive(effectsActive);
    this.#longTasks.setActive(effectsActive);
  }

  readonly #handleLayerStatus = (status: PixiEffectsStatus): void => {
    if (this.#destroyed || this.#status === status) return;
    this.#status = status;
    if (status === 'context-lost') {
      this.#fallback.show({ immediate: true });
      this.#quality.setEffectsActive(false);
      this.#longTasks.setActive(false);
    } else if (status === 'disabled' || status === 'fallback') {
      this.#disableEffectsOnce(status);
      return;
    } else if (status === 'initializing') {
      this.#quality.setEffectsActive(false);
      this.#longTasks.setActive(false);
      this.#motion.invalidate('state');
    } else if (status === 'ready') {
      this.#quality.setEffectsActive(this.#documentVisible);
      this.#longTasks.setActive(this.#documentVisible);
    }
    this.#publishChangedDiagnostics();
  };

  readonly #handleTierChange = (tier: EffectsQualityTier): void => {
    if (this.#destroyed || this.#disabled || tier === this.#tier) return;
    this.#tier = tier;
    this.#layer.setQuality(tier);
    this.#motion.invalidate('state');
  };

  readonly #renderFrame = (tick: { readonly now: number; readonly delta: number; readonly elapsed: number }): MotionRenderResult => {
    if (this.#destroyed || this.#disabled) return { continuous: false };
    try {
      const cameraMoving = tick.now - this.#lastCameraChangedAt < CAMERA_IDLE_MS;
      this.#quality.setCameraMoving(cameraMoving);
      const frame = this.#bridge.createFrame(cameraMoving);
      this.#layer.updateFrameState(frame);
      const result = this.#layer.renderFrame(tick);
      if (this.#layer.status === 'disabled' || this.#layer.status === 'fallback') {
        this.#disableEffectsOnce('render');
        return { continuous: false };
      }
      this.#quality.recordFrame(tick.now);
      if (this.#layer.status === 'ready' && this.#bridge.isCurrent(frame)) {
        this.#fallback.hide();
      }
      this.#publishChangedDiagnostics();
      const cameraActiveUntil = this.#lastCameraChangedAt + CAMERA_IDLE_MS;
      return tick.now < cameraActiveUntil
        ? {
            continuous: result.continuous,
            activeUntil: Math.max(result.activeUntil ?? 0, cameraActiveUntil),
          }
        : result;
    } catch {
      this.#disableEffectsOnce('render');
      return { continuous: false };
    }
  };

  #publishChangedDiagnostics(): void {
    const layerDiagnostics = this.#layer.getDiagnostics();
    const counts = layerDiagnostics.poolCounts;
    const motionState = this.#motion.state;
    const value: EffectsDiagnostics = Object.freeze({
      preference: this.#view.qualityPreference,
      tier: this.#tier,
      status: this.#disabled ? 'disabled' : this.#status,
      motionState,
      fieldCount: counts.fields,
      streamCount: counts.streams,
      ambientSpriteCount: counts.ambient,
      burstCount: counts.bursts,
      activeRafCount: motionState === 'active' || motionState === 'transitioning' ? 1 : 0,
      errorCount: this.#errorCount,
      maxCoordinateDriftCssPx: layerDiagnostics.maxCoordinateDriftCssPx,
    });
    if (diagnosticsEqual(this.#lastDiagnostics, value)) return;
    this.#lastDiagnostics = value;
    this.#options.onDiagnostics?.(value);
  }

  #disableEffectsOnce(phase: string): void {
    if (this.#destroyed || this.#disabled) return;
    this.#disabled = true;
    this.#status = 'disabled';
    this.#errorCount += 1;
    this.#motion.pause();
    this.#quality.setEffectsActive(false);
    this.#longTasks.setActive(false);
    this.#longTasks.disconnect();
    this.#layer.destroy();
    this.#fallback.show({ immediate: true });
    console.error(`Graph effects ${phase} failed`);
    this.#publishChangedDiagnostics();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#motion.destroy();
    this.#longTasks.disconnect();
    this.#unsubscribeQuality();
    this.#quality.destroy();
    this.#layer.destroy();
    this.#fallback.destroy();
    this.#bridge.destroy();
    this.#lastDiagnostics = undefined;
  }
}

export function createGraphEffectsRuntime(options: GraphEffectsRuntimeOptions): GraphEffectsRuntimePort {
  return new GraphEffectsRuntime(options);
}

export type GraphEffectsRuntimeFactory = (
  options: GraphEffectsRuntimeOptions,
) => GraphEffectsRuntimePort;
