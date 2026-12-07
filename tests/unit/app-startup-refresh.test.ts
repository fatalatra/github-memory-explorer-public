import { describe, expect, it, vi } from 'vitest';

import { runStartupRefresh } from '../../src/renderer/app/startup-refresh';
import {
  resolveRefreshOutcome,
  shouldApplyRefreshProgress,
  type RefreshOutcome,
} from '../../src/renderer/app/refresh-status';

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve = (_value: T): void => undefined;
  let reject = (_error: unknown): void => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('runStartupRefresh', () => {
  it('waits for initial load to settle before starting refresh', async () => {
    const initial = deferred<string>();
    const startRefresh = vi.fn();
    const run = runStartupRefresh({ initialLoad: initial.promise, startRefresh });

    expect(startRefresh).not.toHaveBeenCalled();
    initial.resolve('loaded');
    await run;

    expect(startRefresh).toHaveBeenCalledOnce();
  });

  it('falls back after initial load rejection and still starts refresh', async () => {
    const initial = deferred<string>();
    const startRefresh = vi.fn();
    const run = runStartupRefresh({ initialLoad: initial.promise, startRefresh });

    initial.reject(new Error('local snapshot unavailable'));
    await expect(run).resolves.toBeUndefined();
    expect(startRefresh).toHaveBeenCalledOnce();
  });

  it('does not start refresh when the launch is no longer active', async () => {
    const startRefresh = vi.fn();
    await runStartupRefresh({
      initialLoad: Promise.resolve('loaded'),
      startRefresh,
      isActive: () => false,
    });

    expect(startRefresh).not.toHaveBeenCalled();
  });
});

describe('resolveRefreshOutcome', () => {
  it.each([
    ['startup', 'complete', 'Startup refresh complete'],
    ['startup', 'partial', 'Startup refresh complete with partial coverage'],
    ['manual', 'complete', 'Refresh complete'],
    ['manual', 'partial', 'Refresh complete with partial coverage'],
    ['startup', 'cancelled', 'Startup refresh cancelled'],
    ['manual', 'cancelled', 'Refresh cancelled'],
    ['startup', 'failed', 'Startup refresh failed; last-known-good snapshot retained'],
    ['manual', 'failed', 'Refresh failed; last-known-good snapshot retained'],
  ] as const)('%s %s has the stable status contract', (source, outcome, expected) => {
    expect(resolveRefreshOutcome(source, outcome as RefreshOutcome).statusText).toBe(expected);
  });

  it('accepts only complete or partial snapshots and retains the current one otherwise', () => {
    expect(resolveRefreshOutcome('startup', 'complete').shouldAcceptSnapshot).toBe(true);
    expect(resolveRefreshOutcome('startup', 'partial').shouldAcceptSnapshot).toBe(true);
    expect(resolveRefreshOutcome('startup', 'cancelled').shouldAcceptSnapshot).toBe(false);
    expect(resolveRefreshOutcome('startup', 'failed').shouldAcceptSnapshot).toBe(false);
  });

  it('marks cancelled and failed refreshes as projection-preserving outcomes', () => {
    expect(resolveRefreshOutcome('manual', 'complete').preservesProjection).toBe(false);
    expect(resolveRefreshOutcome('manual', 'partial').preservesProjection).toBe(false);
    expect(resolveRefreshOutcome('manual', 'cancelled').preservesProjection).toBe(true);
    expect(resolveRefreshOutcome('manual', 'failed').preservesProjection).toBe(true);
  });

  it('ignores progress events after a terminal refresh outcome', () => {
    expect(shouldApplyRefreshProgress(false)).toBe(true);
    expect(shouldApplyRefreshProgress(true)).toBe(false);
  });
});
