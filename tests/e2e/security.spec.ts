import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { readFileSync } from 'node:fs';

import {
  closeBuiltApp,
  createE2eUserDataDirectory,
  launchBuiltApp,
  removeE2eUserDataDirectory,
  retryElectronEvaluate,
} from './helpers';

test('E2E profiles are unique OS-temp directories with explicit cleanup', async () => {
  const first = await createE2eUserDataDirectory();
  const second = await createE2eUserDataDirectory();
  try {
    expect(first).not.toBe(second);
    expect(isAbsolute(first)).toBe(true);
    expect(first.startsWith(resolve(tmpdir()))).toBe(true);
    await writeFile(resolve(first, 'marker.txt'), 'isolated', 'utf8');
  } finally {
    await removeE2eUserDataDirectory(first);
    await removeE2eUserDataDirectory(second);
  }
  await expect(access(first)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(access(second)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('failed initialization closes Electron but preserves a caller-owned reusable profile', async () => {
  const userDataDirectory = await createE2eUserDataDirectory();
  const marker = resolve(userDataDirectory, 'marker.txt');
  await writeFile(marker, 'retain me', 'utf8');
  let closeCalls = 0;
  const failingApp = {
    firstWindow: async () => { throw new Error('synthetic first-window failure'); },
    close: async () => { closeCalls += 1; },
  } as unknown as ElectronApplication;
  try {
    let failure: unknown;
    try {
      await launchBuiltApp({
        userDataDirectory,
        cleanupUserData: false,
        launchElectron: async () => failingApp,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      name: 'E2eInitializationError',
      userDataDirectory,
    });
    expect(String(failure)).toContain('synthetic first-window failure');
    expect(String(failure)).toContain(userDataDirectory);
    expect(closeCalls).toBe(1);
    await expect(access(marker)).resolves.toBeUndefined();
  } finally {
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});

test('failed initialization preserves and reports an auto-created helper-owned profile', async () => {
  let userDataDirectory: string | undefined;
  let closeCalls = 0;
  const failingApp = {
    firstWindow: async () => { throw new Error('synthetic root-readiness failure'); },
    close: async () => { closeCalls += 1; },
  } as unknown as ElectronApplication;

  try {
    let failure: unknown;
    try {
      await launchBuiltApp({
        launchElectron: async (options) => {
          userDataDirectory = options.env?.GITHUB_MEMORY_EXPLORER_E2E_USER_DATA;
          return failingApp;
        },
      });
    } catch (error) {
      failure = error;
    }

    expect(closeCalls).toBe(1);
    expect(userDataDirectory).toBeTruthy();
    expect(isAbsolute(userDataDirectory!)).toBe(true);
    expect(failure).toMatchObject({
      name: 'E2eInitializationError',
      userDataDirectory,
    });
    expect(String(failure)).toContain('synthetic root-readiness failure');
    expect(String(failure)).toContain(userDataDirectory!);
    await expect(access(userDataDirectory!)).resolves.toBeUndefined();
  } finally {
    if (userDataDirectory !== undefined) {
      await removeE2eUserDataDirectory(userDataDirectory);
    }
  }
});

test('static desktop boundary has no generic invoke and blocks renderer navigation', () => {
  const preload = readFileSync(resolve(process.cwd(), 'src/main/preload.ts'), 'utf8');
  const main = readFileSync(resolve(process.cwd(), 'src/main/main.ts'), 'utf8');
  const windowOptions = readFileSync(resolve(process.cwd(), 'src/main/window-options.ts'), 'utf8');
  expect(preload).toContain("contextBridge.exposeInMainWorld('desktopApi', desktopApi)");
  expect(preload).not.toMatch(/desktopApi[\s\S]*invoke\s*:/u);
  expect(main).toContain("window.webContents.on('will-navigate'");
  expect(main).toContain("window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))");
  expect(main).toContain("app.setPath('userData'");
  expect(main).toContain('GITHUB_MEMORY_EXPLORER_E2E_USER_DATA');
  expect(main).toContain('GITHUB_MEMORY_EXPLORER_E2E_SERVICES');
  expect(main).toContain('DeterministicE2eRefresh');
  expect(windowOptions).toContain('contextIsolation: true');
  expect(windowOptions).toContain('nodeIntegration: false');
  expect(windowOptions).toContain('sandbox: true');
});

test('renderer receives only the immutable typed desktop bridge', async () => {
  const launched = await launchBuiltApp();
  try {
    const bridge = await launched.page.evaluate(() => {
      const api = window.desktopApi as unknown as Record<string, unknown>;
      return { keys: Object.keys(api).sort(), frozen: Object.isFrozen(api), hasInvoke: 'invoke' in api };
    });
    // DesktopApi contract: 14 methods (9 baseline + importGraphifySnapshot (P1.1)
    // + pickGraphifyJsonFile (graphify dialog picker) + onGraphifyFileChanged
    // (P2.5 watch push) + exportGraphToRepo (P2.6) + pickRepoDirectory (P2.6
    // dialog picker)). Legitimate contract growth, still no generic invoke.
    expect(bridge.keys).toEqual([
      'cancelRefresh', 'exportGraphToRepo', 'importGraphifySnapshot', 'loadSettings',
      'loadSnapshot', 'onGraphifyFileChanged', 'onRefreshProgress', 'openGithub',
      'pickGraphifyJsonFile', 'pickRepoDirectory', 'refresh', 'resetBundled',
      'restorePrevious', 'saveSettings',
    ]);
    expect(bridge.frozen).toBe(true);
    expect(bridge.hasInvoke).toBe(false);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('window isolation is active and unsafe GitHub URLs are rejected', async () => {
  const launched = await launchBuiltApp();
  try {
    const preferences = await retryElectronEvaluate(() => launched.app.evaluate(({ BrowserWindow }) => {
      const [window] = BrowserWindow.getAllWindows();
      const values = window.webContents.getLastWebPreferences();
      return {
        contextIsolation: values.contextIsolation,
        nodeIntegration: values.nodeIntegration,
        sandbox: values.sandbox,
      };
    }));
    expect(preferences).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });
    await expect(launched.page.evaluate(() => window.desktopApi.openGithub('https://example.com/')))
      .rejects.toThrow(/GitHub URL/u);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('renderer navigation and window.open attempts are dynamically denied', async () => {
  const launched = await launchBuiltApp();
  try {
    const initialUrl = launched.page.url();
    const initialWindows = await retryElectronEvaluate(
      () => launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    );
    await launched.page.evaluate(() => { window.open('https://example.com/unsafe', '_blank'); });
    await launched.page.waitForTimeout(100);
    expect(await retryElectronEvaluate(
      () => launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    )).toBe(initialWindows);

    await launched.page.evaluate(() => { window.location.href = 'https://example.com/unsafe'; });
    await launched.page.waitForTimeout(100);
    expect(launched.page.url()).toBe(initialUrl);
  } finally {
    await closeBuiltApp(launched);
  }
});
