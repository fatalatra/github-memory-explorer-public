import type { EffectTick, MotionDirectorState } from './effects-types';

export interface EffectFrameScheduler {
  now(): number;
  requestFrame(callback: (timestamp: number) => void): number;
  cancelFrame(id: number): void;
}

export interface MotionFrameSink {
  renderFrame(tick: EffectTick): MotionRenderResult;
}

export interface MotionRenderResult {
  readonly continuous: boolean;
  readonly activeUntil?: number;
}

export interface MotionDirectorPort {
  readonly state: MotionDirectorState;
  invalidate(reason: 'state' | 'camera' | 'transition' | 'resize'): void;
  setReducedMotion(reduced: boolean): void;
  setDocumentVisible(visible: boolean): void;
  setTransitioning(transitioning: boolean): void;
  pause(): void;
  resume(): void;
  destroy(): void;
}

export function createMotionDirector(
  scheduler: EffectFrameScheduler,
  sink: MotionFrameSink,
): MotionDirectorPort {
  let frameId: number | null = null;
  let generation = 0;
  let destroyed = false;
  let explicitlyPaused = false;
  let documentVisible = true;
  let reducedMotion = false;
  let transitioning = false;
  let dirty = false;
  let activationStartedAt: number | null = null;
  let previousFrameAt: number | null = null;

  const isPaused = (): boolean => explicitlyPaused || !documentVisible;

  const resetTiming = (): void => {
    activationStartedAt = null;
    previousFrameAt = null;
  };

  const state = (): MotionDirectorState => {
    if (destroyed) return 'destroyed';
    if (isPaused()) return 'paused';
    if (transitioning) return 'transitioning';
    return frameId === null ? 'idle' : 'active';
  };

  const cancelPending = (preserveWork: boolean): void => {
    if (frameId === null) return;
    const pendingId = frameId;
    frameId = null;
    generation += 1;
    if (preserveWork) dirty = true;
    resetTiming();
    scheduler.cancelFrame(pendingId);
  };

  const renderReduced = (): void => {
    if (destroyed || isPaused() || !dirty) return;
    dirty = false;
    resetTiming();
    const now = scheduler.now();
    sink.renderFrame({ now, delta: 0, elapsed: 0 });
  };

  const schedule = (): void => {
    if (destroyed || isPaused() || reducedMotion || frameId !== null || !dirty) return;
    const callbackGeneration = ++generation;
    try {
      frameId = scheduler.requestFrame((timestamp) => {
        if (destroyed || callbackGeneration !== generation || frameId === null) return;
        frameId = null;
        if (isPaused() || reducedMotion) return;

        dirty = false;
        const activationStart = activationStartedAt;
        const previousFrame = previousFrameAt;
        const firstFrame = activationStart === null || previousFrame === null;
        if (firstFrame) activationStartedAt = timestamp;
        const tick: EffectTick = {
          now: timestamp,
          delta: firstFrame
            ? 0
            : Math.min(100, Math.max(0, timestamp - previousFrame)),
          elapsed: firstFrame
            ? 0
            : Math.max(0, timestamp - activationStart),
        };
        previousFrameAt = timestamp;

        let result: MotionRenderResult;
        try {
          result = sink.renderFrame(tick);
        } catch (error) {
          resetTiming();
          throw error;
        }

        const hasFutureDeadline = result.activeUntil !== undefined
          && Number.isFinite(result.activeUntil)
          && result.activeUntil > timestamp;
        if (result.continuous || hasFutureDeadline) {
          dirty = true;
          schedule();
        } else {
          resetTiming();
        }
      });
    } catch (error) {
      frameId = null;
      generation += 1;
      resetTiming();
      throw error;
    }
  };

  const renderOrSchedule = (): void => {
    if (destroyed || isPaused()) return;
    if (reducedMotion) renderReduced();
    else schedule();
  };

  return {
    get state() {
      return state();
    },

    invalidate(_reason) {
      if (destroyed) return;
      dirty = true;
      renderOrSchedule();
    },

    setReducedMotion(reduced) {
      if (destroyed || reducedMotion === reduced) return;
      reducedMotion = reduced;
      dirty = true;
      if (reduced) cancelPending(true);
      renderOrSchedule();
    },

    setDocumentVisible(visible) {
      if (destroyed || documentVisible === visible) return;
      documentVisible = visible;
      if (!visible) cancelPending(true);
      else renderOrSchedule();
    },

    setTransitioning(value) {
      if (destroyed) return;
      transitioning = value;
    },

    pause() {
      if (destroyed || explicitlyPaused) return;
      explicitlyPaused = true;
      cancelPending(true);
    },

    resume() {
      if (destroyed || !explicitlyPaused) return;
      explicitlyPaused = false;
      dirty = true;
      renderOrSchedule();
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      dirty = false;
      transitioning = false;
      cancelPending(false);
      generation += 1;
      resetTiming();
    },
  };
}
