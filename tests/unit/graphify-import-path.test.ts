import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGraphifyImportService } from '../../src/main/services/graphify-import';
import type { SnapshotV2 } from '../../src/shared/contracts';

const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const base = mkdtempSync(path.join(tmpdir(), 'graphify-import-path-'));
  tempDirs.push(base);
  const graphPath = path.join(base, 'graph.json');
  writeFileSync(graphPath, JSON.stringify({ nodes: [], links: [] }), 'utf8');
  return { graphPath };
}

function promoteOk() {
  return { promote: vi.fn(async (snapshot: SnapshotV2) => snapshot) };
}

describe('graphify import service lastImportedPath', () => {
  it('is undefined before any import', () => {
    const service = createGraphifyImportService({ snapshots: promoteOk() });
    expect(service.lastImportedPath()).toBeUndefined();
  });

  it('remembers the path after a successful import and notifies onImported', async () => {
    const { graphPath } = setup();
    const onImported = vi.fn();
    const service = createGraphifyImportService({ snapshots: promoteOk(), onImported });

    await service.importFromFile(graphPath);
    expect(service.lastImportedPath()).toBe(graphPath);
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(graphPath);
  });

  it('does not remember the path when the file cannot be read', async () => {
    const { graphPath } = setup();
    const onImported = vi.fn();
    const service = createGraphifyImportService({ snapshots: promoteOk(), onImported });

    await expect(service.importFromFile(path.join(path.dirname(graphPath), 'missing.json')))
      .rejects.toThrow(/not readable/u);
    expect(service.lastImportedPath()).toBeUndefined();
    expect(onImported).not.toHaveBeenCalled();
  });

  it('does not remember the path when promote rejects', async () => {
    const { graphPath } = setup();
    const onImported = vi.fn();
    const service = createGraphifyImportService({
      snapshots: { promote: vi.fn(async (): Promise<SnapshotV2> => { throw new Error('unsafe snapshot'); }) },
      onImported,
    });

    await expect(service.importFromFile(graphPath)).rejects.toThrow(/unsafe snapshot/u);
    expect(service.lastImportedPath()).toBeUndefined();
    expect(onImported).not.toHaveBeenCalled();
  });

  it('keeps the earlier path when a re-import fails', async () => {
    const { graphPath } = setup();
    const service = createGraphifyImportService({ snapshots: promoteOk() });
    await service.importFromFile(graphPath);
    expect(service.lastImportedPath()).toBe(graphPath);

    writeFileSync(graphPath, '{ not json', 'utf8');
    await expect(service.importFromFile(graphPath)).rejects.toThrow(/not valid JSON/u);
    expect(service.lastImportedPath()).toBe(graphPath);
  });
});
