import { readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  E2E_USER_DATA_PREFIX,
  e2eNetworkAttemptJournalPath,
  installRemoteRequestBlocker,
  resolveBundledSnapshotPath,
  type BeforeRequestListener,
} from '../../src/main/runtime-policy';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe('bundled baseline runtime path', () => {
  it('uses process.resourcesPath for a packaged application', () => {
    expect(resolveBundledSnapshotPath({
      isPackaged: true,
      resourcesPath: resolve('C:\\package', 'resources'),
      mainDirectory: resolve('C:\\package', 'resources', 'app.asar', 'dist-electron', 'main'),
    })).toBe(resolve('C:\\package', 'resources', 'baseline-v2.json'));
  });

  it('uses the source resources directory in development', () => {
    const mainDirectory = resolve('workspace', 'apps', 'github-memory-explorer', 'dist-electron', 'main');
    expect(resolveBundledSnapshotPath({
      isPackaged: false,
      resourcesPath: resolve('unused-packaged-resources'),
      mainDirectory,
    })).toBe(resolve(mainDirectory, '..', '..', 'resources', 'baseline-v2.json'));
  });
});

describe('deny-by-default Electron network policy', () => {
  it('blocks all HTTP(S) requests and journals only an attempt count in E2E', async () => {
    const directory = await mkdtemp(join(tmpdir(), `${E2E_USER_DATA_PREFIX}network-policy-`));
    directories.push(directory);
    let listener: BeforeRequestListener | undefined;
    const onBeforeRequest = vi.fn((
      filter: { readonly urls: readonly string[] },
      next: BeforeRequestListener,
    ) => {
      expect(filter.urls).toEqual([
        'http://*/*',
        'https://*/*',
        'ws://*/*',
        'wss://*/*',
      ]);
      listener = next;
    });

    installRemoteRequestBlocker({ onBeforeRequest }, { journalDirectory: directory });

    expect(onBeforeRequest).toHaveBeenCalledTimes(1);
    await expect(readFile(e2eNetworkAttemptJournalPath(directory), 'utf8'))
      .resolves.toBe('{"blockedRemoteRequestAttempts":0}\n');
    const firstCallback = vi.fn();
    listener?.({ url: 'https://github.com/private-sensitive-value' }, firstCallback);
    expect(firstCallback).toHaveBeenCalledWith({ cancel: true });
    const secondCallback = vi.fn();
    listener?.({ url: 'http://example.invalid/private-sensitive-value' }, secondCallback);
    expect(secondCallback).toHaveBeenCalledWith({ cancel: true });
    const thirdCallback = vi.fn();
    listener?.({ url: 'wss://example.invalid/private-sensitive-value' }, thirdCallback);
    expect(thirdCallback).toHaveBeenCalledWith({ cancel: true });
    const fourthCallback = vi.fn();
    listener?.({ url: 'ws://example.invalid/private-sensitive-value' }, fourthCallback);
    expect(fourthCallback).toHaveBeenCalledWith({ cancel: true });

    const journal = await readFile(e2eNetworkAttemptJournalPath(directory), 'utf8');
    expect(journal).toBe('{"blockedRemoteRequestAttempts":4}\n');
    expect(journal).not.toContain('github.com');
    expect(journal).not.toContain('example.invalid');
    expect(Object.keys(JSON.parse(journal) as object)).toEqual(['blockedRemoteRequestAttempts']);
  });

  it('installs the blocker before desktop IPC and the first window', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/main/main.ts'), 'utf8');
    const policy = source.indexOf('installRemoteRequestBlocker(');
    const ipc = source.indexOf('registerDesktopIpc();');
    const window = source.indexOf('createMainWindow();');
    expect(policy).toBeGreaterThan(-1);
    expect(policy).toBeLessThan(ipc);
    expect(policy).toBeLessThan(window);
  });
});

describe('isolated E2E path contract', () => {
  it('exports the one accepted temporary-profile prefix', () => {
    expect(E2E_USER_DATA_PREFIX).toBe('github-memory-explorer-e2e-');
  });
});
