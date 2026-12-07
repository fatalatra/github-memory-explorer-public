import { watch } from 'node:fs';
import { stat } from 'node:fs/promises';

import type { GraphifyFileChangedEvent } from '../../shared/contracts';

/**
 * P2.5 watch: follows the last successfully imported Graphify `graph.json`
 * and pushes a debounced `graphify:file-changed` notification when an external
 * writer (e.g. `graphify update`) replaces or rewrites it. Never auto-imports —
 * the renderer decides; the import pipeline's never-blank contract then keeps
 * the last-known-good map on any failure.
 *
 * Design notes:
 * - No new packages: `fs.watch` is injected behind a tiny factory so the
 *   debounce/re-arm logic is unit-testable without touching the disk.
 * - Windows replace semantics: writers usually swap the file via temp+rename,
 *   which invalidates the existing watch handle. Every `rename` event re-arms
 *   the watcher on the same path.
 * - A burst of events (temp write + rename + chmod) collapses into one emit
 *   per debounce window; the payload mtime is read at flush time, and a file
 *   that vanished mid-window stays silent.
 */

export const GRAPHIFY_WATCH_DEBOUNCE_MS = 300;

export interface GraphifyWatcherHandle {
  close(): void;
}

export type GraphifyWatchListener = (eventType: string) => void;

export interface GraphifyWatchDependencies {
  /** `fs.watch` analogue: starts watching `filePath`, returns a close handle. */
  readonly watchFile: (filePath: string, listener: GraphifyWatchListener) => GraphifyWatcherHandle;
  /** `fs.stat` analogue: resolves the mtime; rejects when the file is gone. */
  readonly statFile: (filePath: string) => Promise<{ readonly mtimeMs: number }>;
  /** Sink for debounced change events. */
  readonly emit: (event: GraphifyFileChangedEvent) => void;
  /** Debounce window in ms. Default: GRAPHIFY_WATCH_DEBOUNCE_MS (300). */
  readonly debounceMs?: number;
}

export interface GraphifyWatchService {
  /** Starts watching `filePath`; a blank path is a no-op. Re-arms if already watching another path. */
  watch(filePath: string): void;
  /** Stops watching and drops any pending notification. Safe when idle. */
  stop(): void;
  /** Currently watched path, or `undefined` when idle. */
  readonly watchedPath: string | undefined;
}

export function createGraphifyWatchService(dependencies: GraphifyWatchDependencies): GraphifyWatchService {
  const debounceMs = dependencies.debounceMs ?? GRAPHIFY_WATCH_DEBOUNCE_MS;
  let target: string | undefined;
  let handle: GraphifyWatcherHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const closeHandle = () => {
    if (handle === undefined) return;
    const current = handle;
    handle = undefined;
    try {
      current.close();
    } catch {
      // Closing an already-dead handle (file replaced) is harmless.
    }
  };

  const arm = (filePath: string) => {
    closeHandle();
    try {
      handle = dependencies.watchFile(filePath, (eventType) => onFsEvent(filePath, eventType));
    } catch {
      // File temporarily unavailable (mid-replace). The pending debounce flush
      // will stat it, and the next event re-arms the handle.
    }
  };

  const onFsEvent = (filePath: string, eventType: string) => {
    if (target !== filePath) return; // late event from a stale handle
    if (eventType === 'rename') arm(filePath);
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, debounceMs);
  };

  const flush = async () => {
    const filePath = target;
    if (filePath === undefined) return;
    let mtimeMs: number;
    try {
      mtimeMs = (await dependencies.statFile(filePath)).mtimeMs;
    } catch {
      // Deleted (or mid-replace) between event and flush: stay silent and make
      // sure the handle is re-armed so a later recreate is still noticed.
      if (handle === undefined && target === filePath) arm(filePath);
      return;
    }
    if (target !== filePath) return; // target moved while awaiting stat
    dependencies.emit({ path: filePath, mtimeMs });
  };

  return {
    get watchedPath() {
      return target;
    },
    watch(filePath: string) {
      if (typeof filePath !== 'string' || filePath.length === 0) return;
      if (target === filePath) return;
      clearTimer();
      target = filePath;
      arm(filePath);
    },
    stop() {
      clearTimer();
      closeHandle();
      target = undefined;
    },
  };
}

/**
 * Production binding over real `fs.watch`/`fs.stat`. Watch errors (e.g. the
 * file vanishing under the handle) close the handle quietly; the service
 * re-arms on the next rename/stat pass, so a recreate is still picked up.
 */
export function createNodeGraphifyWatchService(
  emit: (event: GraphifyFileChangedEvent) => void,
  debounceMs?: number,
): GraphifyWatchService {
  return createGraphifyWatchService({
    emit,
    debounceMs,
    statFile: async (filePath) => {
      const stats = await stat(filePath);
      return { mtimeMs: stats.mtimeMs };
    },
    watchFile: (filePath, listener) => {
      const watcher = watch(filePath, (eventType) => listener(eventType));
      watcher.on('error', () => {
        try {
          watcher.close();
        } catch {
          // already closed
        }
      });
      return { close: () => watcher.close() };
    },
  });
}
