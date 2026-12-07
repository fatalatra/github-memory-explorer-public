import { describe, expect, it, vi } from 'vitest';

import { createSettingsSaveQueue } from '../../src/renderer/app/settings-save-queue';
import type { PersistedSettings } from '../../src/shared/contracts';

function settings(
  effectsQuality: PersistedSettings['effectsQuality'],
  lastMode: PersistedSettings['lastMode'] = 'galaxy',
): PersistedSettings {
  return {
    savedPinIds: [],
    inspectorMode: 'follow',
    panelWidths: { left: 248, right: 320 },
    collapsedPanels: { left: false, right: false },
    density: 'comfortable',
    effectsQuality,
    reducedMotion: false,
    lastMode,
  };
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve = (): void => undefined;
  let reject = (_error: unknown): void => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('settings save queue', () => {
  it('serializes writes and coalesces rapid pending changes to the latest value', async () => {
    const firstWrite = deferred();
    const writes: PersistedSettings[] = [];
    let active = 0;
    let maximumActive = 0;
    const save = vi.fn(async (value: PersistedSettings) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      writes.push(value);
      try {
        if (writes.length === 1) await firstWrite.promise;
      } finally {
        active -= 1;
      }
    });
    const queue = createSettingsSaveQueue(save);
    queue.markPersisted(settings('auto'));

    const first = queue.enqueue(settings('ultra'));
    const superseded = queue.enqueue(settings('auto', 'blueprint'));
    const latest = queue.enqueue(settings('ultra', 'blueprint'));

    expect(save).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([settings('ultra')]);
    expect(maximumActive).toBe(1);

    firstWrite.resolve();
    await Promise.all([first, superseded, latest]);

    expect(writes).toEqual([
      settings('ultra'),
      settings('ultra', 'blueprint'),
    ]);
    expect(maximumActive).toBe(1);
  });

  it('continues after rejection and never treats the rejected value as persisted', async () => {
    const firstWrite = deferred();
    const writes: PersistedSettings[] = [];
    const save = vi.fn(async (value: PersistedSettings) => {
      writes.push(value);
      if (writes.length === 1) await firstWrite.promise;
    });
    const queue = createSettingsSaveQueue(save);
    const rejectedValue = settings('ultra');
    const laterValue = settings('auto', 'blueprint');

    const rejected = queue.enqueue(rejectedValue);
    const later = queue.enqueue(laterValue);
    firstWrite.reject(new Error('synthetic save failure'));

    await expect(rejected).rejects.toThrow('synthetic save failure');
    await expect(later).resolves.toBeUndefined();
    await expect(queue.enqueue(rejectedValue)).resolves.toBeUndefined();

    expect(writes).toEqual([rejectedValue, laterValue, rejectedValue]);
  });
});
