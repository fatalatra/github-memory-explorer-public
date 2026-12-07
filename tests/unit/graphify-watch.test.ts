import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createGraphifyWatchService,
  GRAPHIFY_WATCH_DEBOUNCE_MS,
} from '../../src/main/services/graphify-watch';

interface HarnessOptions {
  readonly statError?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const listeners = new Map<string, (eventType: string) => void>();
  const closeLog: string[] = [];
  const watchFile = vi.fn((filePath: string, listener: (eventType: string) => void) => {
    listeners.set(filePath, listener);
    return {
      close: () => {
        closeLog.push(filePath);
        if (listeners.get(filePath) === listener) listeners.delete(filePath);
      },
    };
  });
  const statFile = vi.fn(async (filePath: string) => {
    if (options.statError === true) throw new Error(`gone: ${filePath}`);
    return { mtimeMs: 4321 };
  });
  const emit = vi.fn();
  const service = createGraphifyWatchService({ watchFile, statFile, emit });
  return { service, watchFile, statFile, emit, listeners, closeLog };
}

describe('createGraphifyWatchService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is a no-op until a path is provided', () => {
    const { service, watchFile, emit } = createHarness();
    expect(service.watchedPath).toBeUndefined();
    expect(watchFile).not.toHaveBeenCalled();

    service.stop(); // nothing watched: must not throw
    service.watch(''); // blank path is ignored
    expect(service.watchedPath).toBeUndefined();
    expect(watchFile).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('debounces a burst of fs events into a single emit', async () => {
    vi.useFakeTimers();
    const { service, watchFile, emit, listeners } = createHarness();
    service.watch('C:\\graphs\\graph.json');
    expect(service.watchedPath).toBe('C:\\graphs\\graph.json');
    expect(watchFile).toHaveBeenCalledTimes(1);

    const listener = listeners.get('C:\\graphs\\graph.json');
    expect(listener).toBeDefined();
    listener!('change');
    listener!('change');
    listener!('change');

    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS - 1);
    expect(emit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ path: 'C:\\graphs\\graph.json', mtimeMs: 4321 });
  });

  it('re-arms the watcher after a rename event (Windows replace semantics)', async () => {
    vi.useFakeTimers();
    const { service, watchFile, emit, listeners, closeLog } = createHarness();
    service.watch('C:\\graphs\\graph.json');
    const first = listeners.get('C:\\graphs\\graph.json');
    expect(first).toBeDefined();

    first!('rename');
    expect(closeLog).toEqual(['C:\\graphs\\graph.json']);
    expect(watchFile).toHaveBeenCalledTimes(2);

    const second = listeners.get('C:\\graphs\\graph.json');
    expect(second).toBeDefined();
    expect(second).not.toBe(first);

    second!('change');
    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ path: 'C:\\graphs\\graph.json', mtimeMs: 4321 });
  });

  it('stays silent when the file disappears before the debounce flush', async () => {
    vi.useFakeTimers();
    const { service, emit, listeners } = createHarness({ statError: true });
    service.watch('C:\\graphs\\graph.json');
    listeners.get('C:\\graphs\\graph.json')!('change');
    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS * 2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('stop() closes the handle and suppresses pending events', async () => {
    vi.useFakeTimers();
    const { service, emit, listeners, closeLog } = createHarness();
    service.watch('C:\\graphs\\graph.json');
    listeners.get('C:\\graphs\\graph.json')!('change');

    service.stop();
    expect(closeLog).toEqual(['C:\\graphs\\graph.json']);
    expect(service.watchedPath).toBeUndefined();

    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS * 2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('ignores events from a stale handle after the watch target moves', async () => {
    vi.useFakeTimers();
    const { service, watchFile, emit, listeners, closeLog } = createHarness();
    service.watch('C:\\graphs\\a.json');
    const stale = listeners.get('C:\\graphs\\a.json');
    expect(stale).toBeDefined();

    service.watch('C:\\graphs\\b.json');
    expect(service.watchedPath).toBe('C:\\graphs\\b.json');
    expect(watchFile).toHaveBeenCalledTimes(2);
    expect(closeLog).toEqual(['C:\\graphs\\a.json']);

    stale!('change'); // late event from the closed handle
    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS * 2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('can watch again after stop()', async () => {
    vi.useFakeTimers();
    const { service, watchFile, emit, listeners } = createHarness();
    service.watch('C:\\graphs\\graph.json');
    service.stop();
    service.watch('C:\\graphs\\graph.json');
    expect(watchFile).toHaveBeenCalledTimes(2);

    listeners.get('C:\\graphs\\graph.json')!('change');
    await vi.advanceTimersByTimeAsync(GRAPHIFY_WATCH_DEBOUNCE_MS);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
