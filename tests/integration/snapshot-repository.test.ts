import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SettingsRepository,
} from '../../src/main/services/settings-repository';
import type { SnapshotRepositoryStep } from '../../src/main/services/snapshot-repository';
import type { PersistedSettings, SnapshotV2 } from '../../src/shared/contracts';
import { assertSafeSnapshot } from '../../src/shared/safety';
import {
  createSnapshotHarness,
  snapshotAt,
  type SnapshotHarness,
} from '../fixtures/refresh-harness';

const harnesses: SnapshotHarness[] = [];

async function harness(options?: Parameters<typeof createSnapshotHarness>[0]): Promise<SnapshotHarness> {
  const value = await createSnapshotHarness(options);
  harnesses.push(value);
  return value;
}

async function optionalBytes(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function tempNames(directory: string): Promise<string[]> {
  try {
    return (await fs.readdir(directory)).filter((name) => name.endsWith('.tmp')).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((value) => value.cleanup()));
});

describe('SnapshotRepository', () => {
  it('promotes only canonical bytes and rotates current to previous', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    const candidate = snapshotAt('2026-07-11T00:00:00.000Z');

    const promoted = await value.repository.promote(candidate);

    expect(promoted).toEqual(candidate);
    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(candidate));
    expect(await fs.readFile(value.paths.previous)).toEqual(before);
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });

  it('ignores and preserves a crash-orphan temp while a uniquely owned promotion succeeds', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    const foreignTemp = path.join(value.paths.snapshotsDirectory, 'next.tmp');
    await fs.writeFile(foreignTemp, 'owned-by-another-transaction', { flag: 'wx' });
    const candidate = snapshotAt('2026-07-11T01:00:00.000Z');

    await expect(value.repository.promote(candidate)).resolves.toEqual(candidate);

    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(candidate));
    expect(await fs.readFile(value.paths.previous)).toEqual(before);
    expect(await fs.readFile(foreignTemp, 'utf8')).toBe('owned-by-another-transaction');
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual(['next.tmp']);
  });

  it('rejects a same-instance concurrent promotion without touching the active writer temp', async () => {
    let releaseWriter = (): void => undefined;
    let writerEntered = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      writerEntered = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    let held = false;
    const value = await harness({
      afterStep: async (step) => {
        if (step === 'after-write-next' && !held) {
          held = true;
          writerEntered();
          await released;
        }
      },
    });
    const first = value.repository.promote(snapshotAt('2026-07-11T01:10:00.000Z'));
    await entered;

    await expect(value.repository.promote(snapshotAt('2026-07-11T01:20:00.000Z')))
      .rejects.toThrow(/transaction.*active/i);
    releaseWriter();
    await expect(first).resolves.toMatchObject({ generatedAt: '2026-07-11T01:10:00.000Z' });
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });

  const failureSteps: SnapshotRepositoryStep[] = [
    'after-write-next',
    'after-sync-next-file',
    'after-sync-next-directory',
    'after-remove-previous',
    'after-rename-current-to-previous',
    'after-sync-previous-directory',
    'after-rename-next-to-current',
    'after-sync-current-directory',
    'after-verify-current',
  ];

  it.each(failureSteps)('rolls back exact recovery bytes after injected %s failure', async (step) => {
    const value = await harness();
    const currentBefore = await fs.readFile(value.paths.current);
    const previousBefore = await fs.readFile(value.paths.previous);
    value.setFault(step);

    await expect(value.repository.promote(snapshotAt('2026-07-11T02:00:00.000Z')))
      .rejects.toThrow(`injected ${step}`);

    expect(await fs.readFile(value.paths.current)).toEqual(currentBefore);
    expect(await fs.readFile(value.paths.previous)).toEqual(previousBefore);
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });

  it('rejects an unsafe candidate before creating a temp file', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    const candidate = snapshotAt('2026-07-11T03:00:00.000Z');
    candidate.entities[0].label = 'password=raw-secret-sentinel';

    await expect(value.repository.promote(candidate)).rejects.toThrow(/forbidden/i);

    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });

  it('rolls back when exact promoted bytes are corrupted before verification', async () => {
    let currentPath = '';
    const value = await harness({
      afterStep: async (step) => {
        if (step === 'after-rename-next-to-current') {
          await fs.writeFile(currentPath, '{corrupted-after-rename');
        }
      },
    });
    currentPath = value.paths.current;
    const currentBefore = await fs.readFile(value.paths.current);
    const previousBefore = await fs.readFile(value.paths.previous);

    await expect(value.repository.promote(snapshotAt('2026-07-11T03:30:00.000Z')))
      .rejects.toThrow();

    expect(await fs.readFile(value.paths.current)).toEqual(currentBefore);
    expect(await fs.readFile(value.paths.previous)).toEqual(previousBefore);
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });

  it('quarantines corrupt current bytes and falls back to a safe previous snapshot', async () => {
    const previous = snapshotAt('2026-07-08T00:00:00.000Z');
    const value = await harness({ previous });
    const rawSentinel = 'raw-corrupt-password=do-not-log';
    await fs.writeFile(value.paths.diagnostics, `${rawSentinel}\n`);
    await fs.writeFile(value.paths.current, `{${rawSentinel}`);

    const loaded = await value.repository.loadCurrent();

    expect(loaded).toEqual(previous);
    const names = await fs.readdir(value.paths.snapshotsDirectory);
    const quarantine = names.find((name) => name.startsWith('corrupt-current-') && name.endsWith('.json'));
    expect(quarantine).toBeDefined();
    expect(await optionalBytes(value.paths.current)).toBeUndefined();
    const diagnostics = await fs.readFile(value.paths.diagnostics, 'utf8');
    expect(diagnostics).toContain('corrupt-current');
    expect(diagnostics).not.toContain(rawSentinel);
  });

  it('falls back to the bundled snapshot when neither recovery file is valid', async () => {
    const bundled = snapshotAt('2026-07-01T00:00:00.000Z');
    const value = await harness({ current: null, previous: null, bundled });
    await fs.writeFile(value.paths.previous, 'not-json');

    await expect(value.repository.loadCurrent()).resolves.toEqual(bundled);
  });

  it('restorePrevious swaps recovery copies through the same transaction', async () => {
    const current = snapshotAt('2026-07-10T00:00:00.000Z');
    const previous = snapshotAt('2026-07-09T00:00:00.000Z');
    const value = await harness({ current, previous });

    await expect(value.repository.restorePrevious()).resolves.toEqual(previous);

    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(previous));
    expect(await fs.readFile(value.paths.previous)).toEqual(assertSafeSnapshot(current));
    expect(value.transactionSteps).toContain('after-rename-current-to-previous');
    expect(value.transactionSteps).toContain('after-rename-next-to-current');
  });

  it('resetBundled preserves the prior current as recovery', async () => {
    const current = snapshotAt('2026-07-10T00:00:00.000Z');
    const bundled = snapshotAt('2026-07-01T00:00:00.000Z');
    const value = await harness({ current, bundled });

    await expect(value.repository.resetBundled()).resolves.toEqual(bundled);

    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(bundled));
    expect(await fs.readFile(value.paths.previous)).toEqual(assertSafeSnapshot(current));
  });

  it.each(['restore', 'reset'] as const)('%s rolls back when promotion fails at the commit boundary', async (operation) => {
    const current = snapshotAt('2026-07-10T00:00:00.000Z');
    const previous = snapshotAt('2026-07-09T00:00:00.000Z');
    const value = await harness({ current, previous });
    const currentBefore = await fs.readFile(value.paths.current);
    const previousBefore = await fs.readFile(value.paths.previous);
    value.setFault('after-rename-next-to-current');

    const action = operation === 'restore'
      ? value.repository.restorePrevious()
      : value.repository.resetBundled();
    await expect(action).rejects.toThrow('injected after-rename-next-to-current');

    expect(await fs.readFile(value.paths.current)).toEqual(currentBefore);
    expect(await fs.readFile(value.paths.previous)).toEqual(previousBefore);
    expect(await tempNames(value.paths.snapshotsDirectory)).toEqual([]);
  });
});

describe('SettingsRepository', () => {
  it('persists only the exact allowlist and migrates a retired mode to Galaxy', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    const hostile = JSON.parse(JSON.stringify({
      savedPinIds: ['repository:824ed9f489ba689de83e', 'repository:824ed9f489ba689de83e'],
      inspectorMode: 'pinned',
      panelWidths: { left: 300, right: 360 },
      collapsedPanels: { left: true, right: false },
      density: 'compact',
      effectsQuality: 'ultra',
      reducedMotion: true,
      lastMode: 'chronicle',
      query: 'raw query must not persist',
      entities: [{ body: 'raw entity must not persist' }],
      unknown: 'drop me',
    })) as PersistedSettings & Record<string, unknown>;
    Object.defineProperty(hostile, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    });

    await repository.save(hostile);

    const expected: PersistedSettings = {
      savedPinIds: ['repository:824ed9f489ba689de83e'],
      inspectorMode: 'pinned',
      panelWidths: { left: 300, right: 360 },
      collapsedPanels: { left: true, right: false },
      density: 'compact',
      effectsQuality: 'ultra',
      reducedMotion: true,
      expertCommands: false,
      lastMode: 'galaxy',
    };
    expect(await repository.load()).toEqual(expected);
    const bytes = await fs.readFile(repository.path, 'utf8');
    expect(bytes).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    expect(bytes).not.toMatch(/query|entities|unknown|__proto__|raw entity/i);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('migrates missing or invalid effects quality to Auto and round-trips Ultra', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    await fs.mkdir(path.dirname(repository.path), { recursive: true });
    const { effectsQuality: _omitted, ...legacySettings } = DEFAULT_SETTINGS;
    await fs.writeFile(repository.path, `${JSON.stringify(legacySettings, null, 2)}\n`);

    expect((await repository.load()).effectsQuality).toBe('auto');

    await fs.writeFile(repository.path, `${JSON.stringify({
      ...DEFAULT_SETTINGS,
      effectsQuality: 'balanced',
    }, null, 2)}\n`);
    expect((await repository.load()).effectsQuality).toBe('auto');

    await repository.save({ ...DEFAULT_SETTINGS, effectsQuality: 'ultra' });
    expect((await repository.load()).effectsQuality).toBe('ultra');
  });

  it('resets invalid known values field-by-field without retaining unknown prototypes', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    const input = Object.create({ query: 'inherited raw query' }) as Record<string, unknown>;
    Object.assign(input, {
      savedPinIds: ['bad-id', 42],
      inspectorMode: 'sideways',
      panelWidths: { left: -1, right: Number.POSITIVE_INFINITY, query: 'raw' },
      collapsedPanels: { left: 'yes', right: false },
      density: 'huge',
      effectsQuality: 'balanced',
      reducedMotion: 'yes',
      lastMode: 'unknown',
    });

    await repository.save(input as unknown as PersistedSettings);

    await expect(repository.load()).resolves.toEqual(DEFAULT_SETTINGS);
    expect(await fs.readFile(repository.path, 'utf8')).toBe(`${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`);
  });

  it('rejects otherwise valid settings carried by a custom prototype', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    const input = Object.create({ query: 'inherited raw query', polluted: true }) as PersistedSettings;
    Object.assign(input, {
      savedPinIds: ['repository:824ed9f489ba689de83e'],
      inspectorMode: 'pinned',
      panelWidths: { left: 300, right: 360 },
      collapsedPanels: { left: true, right: true },
      density: 'compact',
      effectsQuality: 'auto',
      reducedMotion: true,
      lastMode: 'chronicle',
    });

    await repository.save(input);

    await expect(repository.load()).resolves.toEqual(DEFAULT_SETTINGS);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('returns defaults for corrupt settings and leaves no temp file', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    await fs.mkdir(path.dirname(repository.path), { recursive: true });
    await fs.writeFile(repository.path, '{raw settings payload');

    await expect(repository.load()).resolves.toEqual(DEFAULT_SETTINGS);
    expect(await tempNames(value.baseDirectory)).toEqual([]);
  });

  it('ignores and preserves a crash-orphan settings temp while the next save succeeds', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    const foreignTemp = path.join(value.baseDirectory, 'settings.next.tmp');
    await fs.mkdir(value.baseDirectory, { recursive: true });
    await fs.writeFile(foreignTemp, 'owned-by-another-writer', { flag: 'wx' });

    await repository.save(DEFAULT_SETTINGS);

    expect(await repository.load()).toEqual(DEFAULT_SETTINGS);
    expect(await fs.readFile(foreignTemp, 'utf8')).toBe('owned-by-another-writer');
    expect(await tempNames(value.baseDirectory)).toEqual(['settings.next.tmp']);
  });

  it('allows only one same-instance settings writer at a time', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });

    const results = await Promise.allSettled([
      repository.save(DEFAULT_SETTINGS),
      repository.save(DEFAULT_SETTINGS),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejected?.reason).toMatchObject({ message: expect.stringMatching(/writer.*active/i) });
    expect(await repository.load()).toEqual(DEFAULT_SETTINGS);
    expect(await tempNames(value.baseDirectory)).toEqual([]);
  });

  it('never writes outside the injected temporary base directory', async () => {
    const value = await harness();
    const repository = new SettingsRepository({ baseDirectory: value.baseDirectory });
    await repository.save(DEFAULT_SETTINGS);

    expect(path.resolve(repository.path).startsWith(`${path.resolve(value.baseDirectory)}${path.sep}`)).toBe(true);
    expect(path.resolve(value.paths.current).startsWith(`${path.resolve(value.baseDirectory)}${path.sep}`)).toBe(true);
  });
});
