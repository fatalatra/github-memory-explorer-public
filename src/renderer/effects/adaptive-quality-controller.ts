import type { EffectsQualityPreference } from '../../shared/contracts';
import type { EffectsQualityTier } from './effects-types';

const WINDOW_DURATION_MS = 1_000;
const DOWNGRADE_P95_MS = 33.3;
const UPGRADE_P95_MS = 20;
const DOWNGRADE_WINDOW_COUNT = 3;
const UPGRADE_WINDOW_COUNT = 10;
const LONG_TASK_THRESHOLD_MS = 100;
const TIER_CHANGE_DWELL_MS = 15_000;

export interface AdaptiveQualityControllerPort {
  readonly preference: EffectsQualityPreference;
  readonly tier: EffectsQualityTier;
  setPreference(preference: EffectsQualityPreference): void;
  setCameraMoving(moving: boolean): void;
  setEffectsActive(active: boolean): void;
  recordFrame(timestamp: number): void;
  recordLongTask(duration: number, timestamp: number): void;
  subscribe(listener: (tier: EffectsQualityTier) => void): () => void;
  destroy(): void;
}

export interface AdaptiveQualityDependencies {
  readonly now: () => number;
  readonly initialPreference: EffectsQualityPreference;
}

export function createAdaptiveQualityController(
  dependencies: AdaptiveQualityDependencies,
): AdaptiveQualityControllerPort {
  let preference = dependencies.initialPreference;
  // Auto starts light; Ultra only when the user explicitly asks for it.
  let tier: EffectsQualityTier = dependencies.initialPreference === 'ultra' ? 'ultra' : 'balanced';
  let effectsActive = false;
  let cameraMoving = false;
  let destroyed = false;
  let windowStartedAt: number | undefined;
  let previousFrameAt: number | undefined;
  let frameIntervals: number[] = [];
  let consecutiveBadWindows = 0;
  let consecutiveGoodWindows = 0;
  let lastTierChangeAt: number | undefined;
  const listeners = new Set<(tier: EffectsQualityTier) => void>();

  function resetMeasurement(): void {
    windowStartedAt = undefined;
    previousFrameAt = undefined;
    frameIntervals = [];
    consecutiveBadWindows = 0;
    consecutiveGoodWindows = 0;
  }

  function dwellComplete(timestamp: number): boolean {
    return lastTierChangeAt === undefined || timestamp - lastTierChangeAt >= TIER_CHANGE_DWELL_MS;
  }

  function changeTier(nextTier: EffectsQualityTier, timestamp: number): void {
    if (tier === nextTier) return;
    tier = nextTier;
    lastTierChangeAt = timestamp;
    resetMeasurement();
    for (const listener of [...listeners]) listener(tier);
  }

  function completeWindow(timestamp: number): void {
    const sorted = [...frameIntervals].sort((left, right) => left - right);
    const p95Index = Math.ceil(sorted.length * 0.95) - 1;
    const p95 = sorted[p95Index];

    windowStartedAt = timestamp;
    previousFrameAt = timestamp;
    frameIntervals = [];

    if (p95 === undefined || preference !== 'auto') return;

    if (tier === 'ultra') {
      consecutiveBadWindows = p95 > DOWNGRADE_P95_MS ? consecutiveBadWindows + 1 : 0;
      consecutiveGoodWindows = 0;
      if (consecutiveBadWindows >= DOWNGRADE_WINDOW_COUNT && dwellComplete(timestamp)) {
        changeTier('balanced', timestamp);
      }
      return;
    }

    // Auto stays on balanced — Orbit stays readable on Win11 without GPU thrash.
    consecutiveGoodWindows = 0;
    consecutiveBadWindows = 0;
  }

  return {
    get preference() {
      return preference;
    },
    get tier() {
      return tier;
    },
    setPreference(nextPreference) {
      if (destroyed || preference === nextPreference) return;
      preference = nextPreference;
      resetMeasurement();
      if (nextPreference === 'ultra') changeTier('ultra', dependencies.now());
      else changeTier('balanced', dependencies.now());
    },
    setCameraMoving(moving) {
      if (destroyed) return;
      cameraMoving = moving;
    },
    setEffectsActive(active) {
      if (destroyed || effectsActive === active) return;
      effectsActive = active;
      resetMeasurement();
    },
    recordFrame(timestamp) {
      if (destroyed || !effectsActive || !Number.isFinite(timestamp)) return;
      if (previousFrameAt === undefined || windowStartedAt === undefined) {
        windowStartedAt = timestamp;
        previousFrameAt = timestamp;
        return;
      }
      if (timestamp <= previousFrameAt) return;

      frameIntervals.push(timestamp - previousFrameAt);
      previousFrameAt = timestamp;
      if (timestamp - windowStartedAt >= WINDOW_DURATION_MS) completeWindow(timestamp);
    },
    recordLongTask(duration, timestamp) {
      if (
        destroyed
        || !effectsActive
        || preference !== 'auto'
        || !Number.isFinite(duration)
        || !Number.isFinite(timestamp)
        || duration <= LONG_TASK_THRESHOLD_MS
      ) return;

      resetMeasurement();
      if (tier === 'ultra' && dwellComplete(timestamp)) changeTier('balanced', timestamp);
    },
    subscribe(listener) {
      if (destroyed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      resetMeasurement();
      listeners.clear();
    },
  };
}
