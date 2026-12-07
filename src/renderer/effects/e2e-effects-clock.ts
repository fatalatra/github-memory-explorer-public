import type { EffectFrameScheduler } from './motion-director';

export const E2E_EFFECTS_CLOCK_EVENT = 'gme:e2e-effects-clock';

const manualClocks = new WeakMap<Window, EffectFrameScheduler>();

function createRealtimeScheduler(view: Window): EffectFrameScheduler {
  return {
    now: () => view.performance.now(),
    requestFrame: (callback) => view.requestAnimationFrame(callback),
    cancelFrame: (id) => view.cancelAnimationFrame(id),
  };
}

function createManualScheduler(view: Window): EffectFrameScheduler {
  let now = 0;
  let nextId = 1;
  let queued = new Map<number, (timestamp: number) => void>();
  view.addEventListener(E2E_EFFECTS_CLOCK_EVENT, (event) => {
    const timestamp = (event as CustomEvent<{ now?: unknown }>).detail?.now;
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return;
    now = timestamp;
    const captured = queued;
    queued = new Map();
    for (const callback of captured.values()) callback(timestamp);
  });
  return {
    now: () => now,
    requestFrame(callback) {
      const id = nextId++;
      queued.set(id, callback);
      return id;
    },
    cancelFrame(id) {
      queued.delete(id);
    },
  };
}

export function effectsFrameScheduler(view: Window): EffectFrameScheduler {
  if (new URLSearchParams(view.location.search).get('effectsClock') !== 'manual') {
    return createRealtimeScheduler(view);
  }
  const existing = manualClocks.get(view);
  if (existing !== undefined) return existing;
  const created = createManualScheduler(view);
  manualClocks.set(view, created);
  return created;
}
