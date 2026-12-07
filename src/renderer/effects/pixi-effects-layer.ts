import type { MotionFrameSink, MotionRenderResult } from './motion-director';
import {
  EFFECT_LIMITS,
  MODE_TRANSITION_MS,
  type ModeEffectProfileRegistry,
} from './mode-effect-profile';
import type {
  EffectsFrameState,
  EffectsQualityTier,
  EffectsRevision,
  EffectScene,
  EffectTick,
  PixiEffectsStatus,
} from './effects-types';
import { effectStreamPointAtProgress } from './effect-stream-path';
import type {
  EffectsLayerHostPort,
  PixiRuntimeDiagnostics,
  PixiRuntimeFactory,
  PixiRuntimePort,
  PixiRenderedPoint,
} from './pixi-runtime-port';

const LAYER_ID = 'memory-pixi-effects';
const CONTEXT_RESTORE_TIMEOUT_MS = 3_000;
const EMPTY_DIAGNOSTICS: PixiRuntimeDiagnostics = Object.freeze({
  poolCounts: Object.freeze({ fields: 0, streams: 0, ambient: 0, bursts: 0 }),
  maxCoordinateDriftCssPx: 0,
});

export interface PixiEffectsLayerPort extends MotionFrameSink {
  readonly status: PixiEffectsStatus;
  mount(host: EffectsLayerHostPort): Promise<void>;
  updateFrameState(frame: EffectsFrameState): void;
  setQuality(quality: EffectsQualityTier): void;
  getDiagnostics(): PixiRuntimeDiagnostics;
  pause(): void;
  resume(): void;
  destroy(): void;
}

export interface PixiEffectsLayerDependencies {
  readonly runtimeFactory: PixiRuntimeFactory;
  readonly profiles: ModeEffectProfileRegistry;
  readonly isCurrent: (revision: EffectsRevision) => boolean;
  readonly onStatusChange?: (status: PixiEffectsStatus) => void;
}

export function createPixiEffectsLayer(
  dependencies: PixiEffectsLayerDependencies,
): PixiEffectsLayerPort {
  let status: PixiEffectsStatus = 'unmounted';
  let host: EffectsLayerHostPort | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let runtime: PixiRuntimePort | undefined;
  let frame: EffectsFrameState | undefined;
  let quality: EffectsQualityTier = 'ultra';
  let generation = 0;
  let destroyed = false;
  let paused = false;
  let terminal = false;
  let restoreAttempted = false;
  let hasRenderedCurrentFrame = false;
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  let canvasGeneration = 0;
  let runtimeGeneration = 0;
  let measuredCoordinateDriftCssPx = 0;
  let lastRenderedMode: EffectsFrameState['mode'] | undefined;
  let lastRenderedScene: EffectScene | undefined;
  let retainedOutgoingScene: EffectScene | undefined;
  let retainedTransitionGeneration: number | undefined;
  let lastViewportAnchor: PixiRenderedPoint | undefined;

  type AlignmentSnapshot = {
    readonly fields: readonly {
      readonly ordinal: number;
      readonly expected: PixiRenderedPoint;
      readonly actual: (PixiRenderedPoint & { readonly alpha: number; readonly visible: boolean }) | null;
    }[];
    readonly selected: { readonly sigma: PixiRenderedPoint; readonly effect: PixiRenderedPoint } | null;
    readonly streams: readonly {
      readonly sigmaSource: PixiRenderedPoint;
      readonly sigmaTarget: PixiRenderedPoint;
      readonly effectSource: PixiRenderedPoint;
      readonly effectTarget: PixiRenderedPoint;
      readonly packetActual: PixiRenderedPoint;
      readonly packetExpected: PixiRenderedPoint;
    }[];
  };

  const pointDistance = (left: PixiRenderedPoint, right: PixiRenderedPoint): number => Math.hypot(
    left.x - right.x,
    left.y - right.y,
  );

  const e2eAlignmentEnabled = (): boolean => typeof location !== 'undefined'
    && new URLSearchParams(location.search).get('effectsClock') === 'manual';

  const publish = (next: PixiEffectsStatus): void => {
    if (status === next || (destroyed && next !== 'destroyed')) return;
    status = next;
    dependencies.onStatusChange?.(next);
  };

  const resolution = (pixelRatio: number): number => Math.min(
    Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1,
    EFFECT_LIMITS[quality].dpr,
  );

  const clearRestoreTimer = (): void => {
    if (restoreTimer === undefined) return;
    clearTimeout(restoreTimer);
    restoreTimer = undefined;
  };

  const removeContextListeners = (): void => {
    canvas?.removeEventListener('webglcontextlost', onContextLost);
    canvas?.removeEventListener('webglcontextrestored', onContextRestored);
  };

  const createManagedCanvas = (activeHost: EffectsLayerHostPort): HTMLCanvasElement => {
    const created = activeHost.createCanvas(LAYER_ID, {
      beforeLayer: 'edges',
      style: { inset: '0', opacity: '0', pointerEvents: 'none', position: 'absolute' },
    });
    created.style.inset = '0';
    created.style.opacity = '0';
    created.style.pointerEvents = 'none';
    created.style.position = 'absolute';
    created.tabIndex = -1;
    created.setAttribute('aria-hidden', 'true');
    created.setAttribute('data-gme-effects-canvas', 'true');
    created.setAttribute('data-gme-effects-generation', String(++canvasGeneration));
    created.addEventListener('webglcontextlost', onContextLost);
    created.addEventListener('webglcontextrestored', onContextRestored);
    return created;
  };

  const disable = (): void => {
    if (destroyed || terminal) return;
    terminal = true;
    generation += 1;
    paused = true;
    clearRestoreTimer();
    removeContextListeners();
    host?.off('resize', onResize);
    runtime?.destroy();
    runtime = undefined;
    retainedOutgoingScene = undefined;
    retainedTransitionGeneration = undefined;
    lastRenderedScene = undefined;
    lastRenderedMode = undefined;
    lastViewportAnchor = undefined;
    if (canvas !== undefined) canvas.style.opacity = '0';
    publish('disabled');
  };

  const createRuntime = async (capturedGeneration: number): Promise<void> => {
    const activeHost = host;
    const activeCanvas = canvas;
    if (activeHost === undefined || activeCanvas === undefined) return;
    const { width, height } = activeHost.getDimensions();
    let created: PixiRuntimePort;
    try {
      created = await dependencies.runtimeFactory.create(activeCanvas, {
        width,
        height,
        resolution: resolution(activeHost.getRenderParams().pixelRatio),
      });
    } catch {
      if (!destroyed && capturedGeneration === generation) disable();
      return;
    }
    if (destroyed || terminal || capturedGeneration !== generation) {
      created.destroy();
      return;
    }
    runtime = created;
    activeCanvas.setAttribute('data-gme-effects-runtime-generation', String(++runtimeGeneration));
  };

  function onContextLost(event: Event): void {
    if (destroyed || terminal || status === 'context-lost') return;
    event.preventDefault();
    paused = true;
    publish('context-lost');
    clearRestoreTimer();
    restoreTimer = setTimeout(() => disable(), CONTEXT_RESTORE_TIMEOUT_MS);
  }

  function onContextRestored(): void {
    if (destroyed || terminal || status !== 'context-lost' || restoreAttempted) return;
    restoreAttempted = true;
    const capturedGeneration = ++generation;
    removeContextListeners();
    runtime?.destroy();
    runtime = undefined;
    try {
      host?.killLayer(LAYER_ID);
      if (host !== undefined) canvas = createManagedCanvas(host);
    } catch {
      disable();
      return;
    }
    void createRuntime(capturedGeneration).then(() => {
      if (destroyed || terminal || capturedGeneration !== generation) return;
      if (runtime === undefined) {
        disable();
        return;
      }
      paused = false;
      hasRenderedCurrentFrame = false;
      publish('initializing');
    });
  }

  const onResize = (): void => {
    if (destroyed || runtime === undefined || host === undefined) return;
    const { width, height } = host.getDimensions();
    runtime.resize(width, height, resolution(host.getRenderParams().pixelRatio));
  };

  return {
    get status() { return status; },

    async mount(nextHost): Promise<void> {
      if (destroyed || host !== undefined) return;
      host = nextHost;
      canvas = createManagedCanvas(nextHost);
      host.on('resize', onResize);
      publish('initializing');
      await createRuntime(++generation);
    },

    updateFrameState(nextFrame): void {
      if (!destroyed && !terminal) frame = nextFrame;
    },

    setQuality(nextQuality): void {
      if (destroyed || terminal || quality === nextQuality) return;
      quality = nextQuality;
      onResize();
    },

    renderFrame(tick): MotionRenderResult {
      const activeRuntime = runtime;
      const activeFrame = frame;
      if (destroyed || terminal || paused || activeRuntime === undefined || activeFrame === undefined) {
        return { continuous: false };
      }
      const builtScene = dependencies.profiles.get(activeFrame.mode).buildScene(activeFrame, tick, quality);
      const viewportAnchor = activeFrame.nodes.length === 0
        ? undefined
        : Object.freeze({
            x: activeFrame.nodes.reduce((total, node) => total + node.x, 0) / activeFrame.nodes.length,
            y: activeFrame.nodes.reduce((total, node) => total + node.y, 0) / activeFrame.nodes.length,
          });
      const parallaxLimit = Math.max(0, builtScene.parallaxPixels);
      // The effects boundary intentionally owns no pointer/camera transform. Viewport-node
      // motion is the deterministic camera signal already supplied by Sigma; only ambience moves.
      const parallaxOffset = activeFrame.cameraMoving
        && lastViewportAnchor !== undefined
        && viewportAnchor !== undefined
        ? Object.freeze({
            x: Math.max(-parallaxLimit, Math.min(parallaxLimit, lastViewportAnchor.x - viewportAnchor.x)),
            y: Math.max(-parallaxLimit, Math.min(parallaxLimit, lastViewportAnchor.y - viewportAnchor.y)),
          })
        : Object.freeze({ x: 0, y: 0 });
      lastViewportAnchor = viewportAnchor;
      const scene: EffectScene = Object.freeze({ ...builtScene, parallaxOffset });
      const transition = activeFrame.transition;
      const transitionEnd = transition === undefined ? undefined : transition.startedAt + MODE_TRANSITION_MS;
      const animatedTransition = transition !== undefined
        && transition.animated
        && !transition.reducedMotion
        && !activeFrame.reducedMotion
        && transition.layout === activeFrame.mode;
      if (
        animatedTransition
        && transitionEnd !== undefined
        && tick.now < transitionEnd
        && lastRenderedMode !== undefined
        && lastRenderedMode !== activeFrame.mode
        && lastRenderedScene !== undefined
      ) {
        retainedOutgoingScene = lastRenderedScene;
        retainedTransitionGeneration = transition.generation;
      }
      if (
        retainedOutgoingScene !== undefined
        && (
          !animatedTransition
          || transitionEnd === undefined
          || tick.now >= transitionEnd
          || transition?.generation !== retainedTransitionGeneration
          || scene.outgoingOpacity <= 0
        )
      ) {
        retainedOutgoingScene = undefined;
        retainedTransitionGeneration = undefined;
      }
      const outgoingScene = retainedOutgoingScene;
      try {
        activeRuntime.render(scene, tick, quality, outgoingScene);
      } catch {
        disable();
        return { continuous: false };
      }
      lastRenderedMode = activeFrame.mode;
      lastRenderedScene = scene;
      const actual = activeRuntime.getE2eRenderedAlignment?.();
      const expectedFields = [...scene.fields]
        .sort((left, right) => left.id.localeCompare(right.id))
        .slice(0, EFFECT_LIMITS[quality].fields);
      const alignedFields = expectedFields.map((field, ordinal) => {
        const measured = actual?.fields?.[ordinal];
        return Object.freeze({
          ordinal,
          expected: Object.freeze({ x: field.x, y: field.y }),
          actual: measured === undefined ? null : Object.freeze({
            x: measured.x,
            y: measured.y,
            alpha: measured.alpha,
            visible: measured.visible,
          }),
        });
      });
      const expectedStreams = [...scene.streams]
        .sort((left, right) => left.edgeId.localeCompare(right.edgeId))
        .slice(0, EFFECT_LIMITS[quality].streams);
      const alignedStreams = expectedStreams.flatMap((stream, index) => {
        const measured = actual?.streams[index];
        if (measured === undefined) return [];
        const progress = (tick.now % Math.max(1, stream.speedMs)) / Math.max(1, stream.speedMs);
        const packetExpected = effectStreamPointAtProgress(stream, progress);
        return [{
          sigmaSource: Object.freeze({ x: stream.sourceX, y: stream.sourceY }),
          sigmaTarget: Object.freeze({ x: stream.targetX, y: stream.targetY }),
          effectSource: measured.source,
          effectTarget: measured.target,
          packetActual: measured.packet,
          packetExpected,
        }];
      });
      const selectedNode = activeFrame.nodes.find((node) => node.id === activeFrame.selectedEntityId);
      let selected: AlignmentSnapshot['selected'] = null;
      if (selectedNode !== undefined) {
        for (const [index, stream] of expectedStreams.entries()) {
          const measured = actual?.streams[index];
          const edge = activeFrame.edges.find((candidate) => candidate.id === stream.edgeId);
          if (measured === undefined || edge === undefined) continue;
          const effect = edge.sourceId === selectedNode.id
            ? measured.source
            : edge.targetId === selectedNode.id
              ? measured.target
              : undefined;
          if (effect !== undefined) {
            selected = Object.freeze({
              sigma: Object.freeze({ x: selectedNode.x, y: selectedNode.y }),
              effect,
            });
            break;
          }
        }
      }
      const alignment: AlignmentSnapshot = Object.freeze({
        fields: Object.freeze(alignedFields),
        selected,
        streams: Object.freeze(alignedStreams),
      });
      measuredCoordinateDriftCssPx = 0;
      if (selected !== null) {
        measuredCoordinateDriftCssPx = pointDistance(selected.sigma, selected.effect);
      }
      for (const stream of alignedStreams) {
        measuredCoordinateDriftCssPx = Math.max(
          measuredCoordinateDriftCssPx,
          pointDistance(stream.sigmaSource, stream.effectSource),
          pointDistance(stream.sigmaTarget, stream.effectTarget),
          pointDistance(stream.packetExpected, stream.packetActual),
        );
      }
      if (canvas !== undefined && e2eAlignmentEnabled()) {
        Object.defineProperty(canvas, '__gmeE2eAlignment', {
          configurable: true,
          value: alignment,
          writable: true,
        });
      }
      if (dependencies.isCurrent(activeFrame)) {
        hasRenderedCurrentFrame = true;
        if (restoreAttempted) clearRestoreTimer();
        if (canvas !== undefined) canvas.style.opacity = '1';
        publish('ready');
      }
      const transitionActiveUntil = outgoingScene === undefined ? undefined : transitionEnd;
      const frameActiveUntil = transitionActiveUntil === undefined
        ? scene.activeUntil
        : Math.max(scene.activeUntil ?? 0, transitionActiveUntil);
      return frameActiveUntil === undefined
        ? { continuous: scene.continuous }
        : { continuous: scene.continuous, activeUntil: frameActiveUntil };
    },

    getDiagnostics(): PixiRuntimeDiagnostics {
      const diagnostics = runtime?.getDiagnostics() ?? EMPTY_DIAGNOSTICS;
      return {
        ...diagnostics,
        maxCoordinateDriftCssPx: measuredCoordinateDriftCssPx,
      };
    },

    pause(): void {
      if (destroyed || terminal || paused) return;
      paused = true;
      publish('paused');
    },

    resume(): void {
      if (destroyed || terminal || !paused || status === 'context-lost') return;
      paused = false;
      publish(runtime === undefined || !hasRenderedCurrentFrame ? 'initializing' : 'ready');
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      clearRestoreTimer();
      removeContextListeners();
      host?.off('resize', onResize);
      runtime?.destroy();
      runtime = undefined;
      frame = undefined;
      retainedOutgoingScene = undefined;
      retainedTransitionGeneration = undefined;
      lastRenderedScene = undefined;
      lastRenderedMode = undefined;
      lastViewportAnchor = undefined;
      if (host !== undefined) host.killLayer(LAYER_ID);
      host = undefined;
      canvas = undefined;
      measuredCoordinateDriftCssPx = 0;
      publish('destroyed');
    },
  };
}
