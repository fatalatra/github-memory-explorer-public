import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerIpcHandlers, REGISTERED_INVOKE_CHANNELS } from '../../src/main/ipc';
import { createGraphifyImportService } from '../../src/main/services/graphify-import';
import { SnapshotRepository } from '../../src/main/services/snapshot-repository';

const FIXED_TIME = '2026-07-18T03:15:00.000Z';

function smallGraph() {
  return {
    directed: true,
    multigraph: false,
    graph: {},
    nodes: [
      { id: 'src_a', label: 'a.ts', file_type: 'code', source_file: 'src/a.ts', source_location: 'L1', _origin: 'ast', community: 1, community_name: 'Community 1' },
      { id: 'src_a_run', label: 'run()', file_type: 'code', source_file: 'src/a.ts', source_location: 'L4', _origin: 'ast', community: 1, community_name: 'Community 1' },
    ],
    links: [
      { source: 'src_a', target: 'src_a_run', relation: 'contains', confidence: 'EXTRACTED', confidence_score: 1, weight: 1, source_file: 'src/a.ts', source_location: 'L4', _origin: 'ast' },
    ],
    hyperedges: [],
  };
}

function createIpcHarness(graphifyImport: { importFromFile: (filePath: string) => Promise<unknown> }) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerIpcHandlers({
    ipcMain: {
      handle: (channel, handler) => { handlers.set(channel, handler); },
      removeHandler: (channel) => { handlers.delete(channel); },
    },
    snapshots: {
      loadCurrent: vi.fn(),
      restorePrevious: vi.fn(),
      resetBundled: vi.fn(),
    },
    refresh: {
      run: vi.fn(),
      cancel: vi.fn(),
      subscribe: () => () => undefined,
    },
    settings: { load: vi.fn(), save: vi.fn() },
    graphifyImport,
    openExternal: vi.fn(),
    emitProgress: vi.fn(),
  });
  return (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing handler: ${channel}`);
    return Promise.resolve().then(() => handler(Object.freeze({}), ...args));
  };
}

describe('snapshot:import-graphify IPC', () => {
  it('registers the channel in the invoke allowlist', () => {
    expect(REGISTERED_INVOKE_CHANNELS).toContain('snapshot:import-graphify');
  });

  it('routes a valid absolute .json path to the import service', async () => {
    const graphifyImport = { importFromFile: vi.fn(async () => ({ nodes: 2, edges: 1 })) };
    const invoke = createIpcHarness(graphifyImport);
    const filePath = path.resolve('fixtures/graph.json');
    await expect(invoke('snapshot:import-graphify', filePath)).resolves.toEqual({ nodes: 2, edges: 1 });
    expect(graphifyImport.importFromFile).toHaveBeenCalledWith(filePath);
  });

  it('rejects invalid arguments before touching the service', async () => {
    const graphifyImport = { importFromFile: vi.fn(async () => ({})) };
    const invoke = createIpcHarness(graphifyImport);
    const rejected: unknown[] = [
      undefined,
      null,
      42,
      '',
      'relative/graph.json',
      path.resolve('graph.txt'),
      `C:\\${'a'.repeat(600)}.json`,
      'C:\\bad\u0001path\\graph.json',
    ];
    for (const value of rejected) {
      await expect(invoke('snapshot:import-graphify', value)).rejects.toThrow(/graphify import path/u);
    }
    await expect(invoke('snapshot:import-graphify')).rejects.toThrow(/exactly one/u);
    expect(graphifyImport.importFromFile).not.toHaveBeenCalled();
  });
});

describe('graphify import service (real SnapshotRepository)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

  function setup() {
    const base = mkdtempSync(path.join(tmpdir(), 'graphify-import-'));
    tempDirs.push(base);
    const snapshots = new SnapshotRepository({
      baseDirectory: path.join(base, 'userData'),
      bundledSnapshotPath: path.join(base, 'bundled.json'),
    });
    const graphPath = path.join(base, 'graph.json');
    return { snapshots, graphPath };
  }

  it('converts and promotes a graph file, leaving a loadable snapshot', async () => {
    const { snapshots, graphPath } = setup();
    writeFileSync(graphPath, JSON.stringify(smallGraph()), 'utf8');
    const service = createGraphifyImportService({ snapshots });

    const stats = await service.importFromFile(graphPath, { generatedAt: FIXED_TIME });
    expect(stats).toMatchObject({ nodes: 2, edges: 1, skipped: { nodes: 0, edges: 0 }, containsAsReferences: 1 });

    const current = await snapshots.loadCurrent();
    expect(current.owner).toBe('fatalatra');
    expect(current.entities).toHaveLength(5);
  });

  it('keeps the last-known-good snapshot when the import file is broken', async () => {
    const { snapshots, graphPath } = setup();
    writeFileSync(graphPath, JSON.stringify(smallGraph()), 'utf8');
    const service = createGraphifyImportService({ snapshots });
    await service.importFromFile(graphPath, { generatedAt: FIXED_TIME });
    const before = await snapshots.loadCurrent();

    writeFileSync(graphPath, '{ not json', 'utf8');
    await expect(service.importFromFile(graphPath)).rejects.toThrow(/not valid JSON/u);
    expect(await snapshots.loadCurrent()).toEqual(before);

    writeFileSync(graphPath, JSON.stringify({ nodes: [], edges: [] }), 'utf8');
    await expect(service.importFromFile(graphPath)).rejects.toThrow(/'links', not 'edges'/u);
    expect(await snapshots.loadCurrent()).toEqual(before);
  });

  it('rejects missing files and directories with clear errors', async () => {
    const { snapshots, graphPath } = setup();
    const service = createGraphifyImportService({ snapshots });
    await expect(service.importFromFile(graphPath)).rejects.toThrow(/not readable/u);
    await expect(service.importFromFile(path.dirname(graphPath))).rejects.toThrow(/not a file|not readable/u);
    await expect(service.importFromFile('relative/graph.json')).rejects.toThrow(/absolute/u);
  });
});
