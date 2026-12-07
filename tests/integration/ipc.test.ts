import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';

import {
  REGISTERED_INVOKE_CHANNELS,
  registerIpcHandlers,
  registeredInvokeChannels,
} from '../../src/main/ipc';
import type {
  PersistedSettings,
  RefreshProgress,
  SnapshotV2,
} from '../../src/shared/contracts';

const snapshot = Object.freeze({
  schemaVersion: 2,
  refreshScopeVersion: 1,
  owner: 'fatalatra',
  generatedAt: '2026-07-10T14:02:13.793Z',
  sanitizerVersion: 'test',
  entities: [],
  relationships: [],
  layouts: { galaxy: {}, blueprint: {}, chronicle: {} },
  coverage: {},
}) satisfies SnapshotV2;

const settings = Object.freeze({
  savedPinIds: [],
  inspectorMode: 'follow',
  panelWidths: { left: 248, right: 320 },
  collapsedPanels: { left: false, right: false },
  density: 'comfortable',
  effectsQuality: 'auto',
  reducedMotion: false,
  expertCommands: false,
  lastMode: 'galaxy',
}) satisfies PersistedSettings;

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

function createHarness() {
  const handlers = new Map<string, InvokeHandler>();
  let progressHandler: ((value: RefreshProgress) => void) | undefined;
  const unsubscribe = vi.fn();
  const dependencies = {
    ipcMain: {
      handle: vi.fn((channel: string, handler: InvokeHandler) => {
        handlers.set(channel, handler);
      }),
      removeHandler: vi.fn((channel: string) => {
        handlers.delete(channel);
      }),
    },
    snapshots: {
      loadCurrent: vi.fn(async () => snapshot),
      restorePrevious: vi.fn(async () => snapshot),
      resetBundled: vi.fn(async () => snapshot),
    },
    refresh: {
      run: vi.fn(async () => ({ status: 'complete' as const, snapshot })),
      cancel: vi.fn(),
      subscribe: vi.fn((handler: (value: RefreshProgress) => void) => {
        progressHandler = handler;
        return unsubscribe;
      }),
    },
    settings: {
      load: vi.fn(async () => settings),
      save: vi.fn(async () => undefined),
    },
    graphifyImport: {
      importFromFile: vi.fn(async () => ({
        nodes: 0,
        edges: 0,
        skipped: { nodes: 0, edges: 0 },
        containsAsReferences: 0,
        sanitizedLabels: 0,
        relations: {},
      })),
    },
    graphifyExport: {
      exportToRepo: vi.fn(async () => ({ written: ['C:\\repo\\.graphify\\graph.json'], bytes: 1234 })),
    },
    openExternal: vi.fn(async () => undefined),
    emitProgress: vi.fn(),
  };
  const dispose = registerIpcHandlers(dependencies);
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing handler: ${channel}`);
    return Promise.resolve().then(() => handler(Object.freeze({}), ...args));
  };
  return {
    dependencies,
    dispose,
    handlers,
    invoke,
    emitProgress(value: RefreshProgress) {
      if (!progressHandler) throw new Error('progress subscriber was not registered');
      progressHandler(value);
    },
    unsubscribe,
  };
}

describe('desktop IPC allowlist', () => {
  it('exposes exactly the ten DesktopApi invoke channels', () => {
    const expected = [
      'snapshot:load',
      'refresh:start',
      'refresh:cancel',
      'github:open',
      'settings:load',
      'settings:save',
      'snapshot:restore-previous',
      'snapshot:reset-bundled',
      'snapshot:import-graphify',
      'snapshot:export-graphify',
    ];

    expect(REGISTERED_INVOKE_CHANNELS).toEqual(expected);
    expect(registeredInvokeChannels()).toEqual(expected);
    expect(Object.isFrozen(REGISTERED_INVOKE_CHANNELS)).toBe(true);
    expect(registeredInvokeChannels()).not.toBe(REGISTERED_INVOKE_CHANNELS);
  });

  it('registers only the allowlist and forwards progress through one event sink', () => {
    const harness = createHarness();
    expect([...harness.handlers.keys()]).toEqual(registeredInvokeChannels());
    expect(harness.dependencies.refresh.subscribe).toHaveBeenCalledTimes(1);

    const progress = Object.freeze({ stage: 'trees', completed: 2, total: 5 }) satisfies RefreshProgress;
    harness.emitProgress(progress);
    expect(harness.dependencies.emitProgress).toHaveBeenCalledWith(progress);

    harness.dispose();
    expect(harness.handlers.size).toBe(0);
    expect(harness.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('desktop IPC invocation validation', () => {
  it('routes the six zero-argument operations and rejects extra arguments', async () => {
    const harness = createHarness();
    await expect(harness.invoke('snapshot:load')).resolves.toBe(snapshot);
    await expect(harness.invoke('refresh:start')).resolves.toEqual({ status: 'complete', snapshot });
    await expect(harness.invoke('refresh:cancel')).resolves.toBeUndefined();
    await expect(harness.invoke('settings:load')).resolves.toBe(settings);
    await expect(harness.invoke('snapshot:restore-previous')).resolves.toBe(snapshot);
    await expect(harness.invoke('snapshot:reset-bundled')).resolves.toBe(snapshot);

    for (const channel of [
      'snapshot:load',
      'refresh:start',
      'refresh:cancel',
      'settings:load',
      'snapshot:restore-previous',
      'snapshot:reset-bundled',
    ]) {
      await expect(harness.invoke(channel, null)).rejects.toThrow(/does not accept arguments/u);
    }
    expect(harness.dependencies.refresh.cancel).toHaveBeenCalledTimes(1);
  });

  it('accepts only exact fatalatra GitHub entity URLs', async () => {
    const harness = createHarness();
    const accepted = [
      'https://github.com/fatalatra/signal-platform',
      'https://github.com/fatalatra/signal-platform/commit/abcdef1',
      'https://github.com/fatalatra/signal-platform/issues/42',
      'https://github.com/fatalatra/signal-platform/pull/7',
    ];
    for (const url of accepted) await expect(harness.invoke('github:open', url)).resolves.toBeUndefined();
    expect(harness.dependencies.openExternal.mock.calls.map(([url]) => url)).toEqual(accepted);

    const rejected: unknown[] = [
      undefined,
      null,
      1,
      'javascript:alert(1)',
      'http://github.com/fatalatra/signal-platform',
      'https://github.com/other/signal-platform',
      'https://github.com.evil.test/fatalatra/signal-platform',
      'https://user@github.com/fatalatra/signal-platform',
      'https://github.com:443/fatalatra/signal-platform',
      'https://github.com/fatalatra/signal-platform?tab=readme',
      'https://github.com/fatalatra/signal-platform#readme',
      'https://github.com/fatalatra',
      'https://github.com/fatalatra/signal-platform/settings/hooks',
      'https://github.com/fatalatra/signal-platform%2F..%2Fevil',
    ];
    for (const url of rejected) await expect(harness.invoke('github:open', url)).rejects.toThrow(/GitHub URL/u);
  });

  it('accepts only an exact persisted-settings value', async () => {
    const harness = createHarness();
    await expect(harness.invoke('settings:save', settings)).resolves.toBeUndefined();
    expect(harness.dependencies.settings.save).toHaveBeenCalledWith(settings);

    const invalid = [
      undefined,
      null,
      { ...settings, extra: true },
      { ...settings, lastMode: 'unknown' },
      { ...settings, savedPinIds: ['not-an-entity-id'] },
      { ...settings, panelWidths: { left: 0, right: 320 } },
      { ...settings, collapsedPanels: { left: false } },
      { ...settings, effectsQuality: 'balanced' },
      { ...settings, effectsQuality: 'reduced' },
    ];
    for (const value of invalid) {
      await expect(harness.invoke('settings:save', value)).rejects.toThrow(/settings/u);
    }
    await expect(harness.invoke('settings:save', settings, settings)).rejects.toThrow(/exactly one/u);
  });

  it('exports the graph only into an absolute repo path', async () => {
    const harness = createHarness();
    const absoluteRepo = path.resolve(process.cwd(), 'repo-target');
    await expect(harness.invoke('snapshot:export-graphify', absoluteRepo))
      .resolves.toEqual({ written: ['C:\\repo\\.graphify\\graph.json'], bytes: 1234 });
    expect(harness.dependencies.graphifyExport.exportToRepo).toHaveBeenCalledWith(absoluteRepo);

    const rejected: unknown[] = [
      undefined,
      null,
      42,
      '',
      'relative/path',
      'repo/.graphify',
    ];
    for (const value of rejected) {
      await expect(harness.invoke('snapshot:export-graphify', value)).rejects.toThrow(/absolute path/u);
    }
    expect(harness.dependencies.graphifyExport.exportToRepo).toHaveBeenCalledTimes(1);
    await expect(harness.invoke('snapshot:export-graphify')).rejects.toThrow(/exactly one/u);
    await expect(harness.invoke('snapshot:export-graphify', absoluteRepo, absoluteRepo))
      .rejects.toThrow(/exactly one/u);
  });
});
