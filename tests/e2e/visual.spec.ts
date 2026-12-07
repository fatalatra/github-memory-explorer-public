import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { SnapshotV2 } from '../../src/shared/contracts';
import {
  advanceEffectsClock,
  closeBuiltApp,
  createE2eUserDataDirectory,
  expandNodeBrowser,
  launchBuiltApp,
  removeE2eUserDataDirectory,
  retryElectronEvaluate,
  seedE2eSnapshots,
  type LaunchedApp,
} from './helpers';

const FULL_SIZE = Object.freeze({ width: 1440, height: 900 });
const MINIMUM_SIZE = Object.freeze({ width: 1024, height: 680 });

interface VisualApp {
  readonly launched: LaunchedApp;
  readonly seededUserDataDirectory?: string;
}

async function setContentSize(launched: LaunchedApp, size = FULL_SIZE): Promise<void> {
  await retryElectronEvaluate(() => launched.app.evaluate(({ BrowserWindow }, nextSize) => {
    const [window] = BrowserWindow.getAllWindows();
    window.setContentSize(nextSize.width, nextSize.height);
  }, size));
  await launched.page.waitForFunction(
    ({ width, height }) => Math.abs(document.documentElement.clientWidth - width) <= 1
      && Math.abs(document.documentElement.clientHeight - height) <= 2,
    size,
    { timeout: 3_000 },
  );
}

async function openVisualApp(options: {
  readonly size?: { readonly width: number; readonly height: number };
  readonly snapshot?: SnapshotV2;
} = {}): Promise<VisualApp> {
  let seededUserDataDirectory: string | undefined;
  if (options.snapshot !== undefined) {
    seededUserDataDirectory = await createE2eUserDataDirectory();
    await seedE2eSnapshots(seededUserDataDirectory, { current: options.snapshot });
  }
  const launched = await launchBuiltApp({
    effectsClock: 'manual',
    ...(seededUserDataDirectory === undefined ? {} : {
      userDataDirectory: seededUserDataDirectory,
      cleanupUserData: false,
    }),
  });
  await setContentSize(launched, options.size ?? FULL_SIZE);
  await expect(launched.page.locator('.github-memory-graph').first()).toBeVisible();
  return { launched, seededUserDataDirectory };
}

async function closeVisualApp(value: VisualApp): Promise<void> {
  await closeBuiltApp(value.launched);
  if (value.seededUserDataDirectory !== undefined) {
    await removeE2eUserDataDirectory(value.seededUserDataDirectory);
  }
}

async function capture(launched: LaunchedApp, name: string): Promise<void> {
  await advanceEffectsClock(launched.page, 4_800);
  await launched.page.mouse.move(1, 1);
  await launched.page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement
      && document.activeElement.closest('[aria-label="Command palette"]') === null) {
      document.activeElement.blur();
    }
  });
  await launched.page.waitForFunction(() => document.getAnimations({ subtree: true }).every(
    (animation) => animation.playState !== 'pending' && animation.playState !== 'running',
  ), undefined, { timeout: 2_000 });
  await expect(launched.page).toHaveScreenshot(`${name}.png`, {
    animations: 'disabled',
    caret: 'hide',
    fullPage: false,
    scale: 'css',
  });
}

test('galaxy-first-frame', async () => {
  const visual = await openVisualApp();
  try {
    await expect(visual.launched.page.getByTestId('github-memory-explorer')).toHaveAttribute('data-mode', 'galaxy');
    await capture(visual.launched, 'galaxy-first-frame');
  } finally {
    await closeVisualApp(visual);
  }
});

test('galaxy-selected-repository', async () => {
  const visual = await openVisualApp();
  try {
    await expandNodeBrowser(visual.launched.page);
    await visual.launched.page.getByRole('button', { name: 'signal-platform repository' }).click();
    await expect(visual.launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-selected-entity', /^repository:/u);
    const nodeBrowser = visual.launched.page.locator('[data-node-browser]');
    await nodeBrowser.locator('summary').click();
    await expect(nodeBrowser).not.toHaveAttribute('open', '');
    await capture(visual.launched, 'galaxy-selected-repository');
  } finally {
    await closeVisualApp(visual);
  }
});

test('system-map-selected-signal-platform', async () => {
  const visual = await openVisualApp();
  try {
    await visual.launched.page.getByRole('button', { name: 'System Map' }).click();
    await expandNodeBrowser(visual.launched.page);
    const repository = visual.launched.page.locator('[data-node-browser] li[data-entity-id^="repository:"]')
      .filter({ hasText: 'signal-platform' });
    const repositoryId = await repository.getAttribute('data-entity-id');
    await repository.getByRole('button').click();
    expect(repositoryId).toMatch(/^repository:/u);
    await expect(visual.launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-selected-entity', repositoryId!);
    const nodeBrowser = visual.launched.page.locator('[data-node-browser]');
    await nodeBrowser.locator('summary').click();
    await expect(nodeBrowser).not.toHaveAttribute('open', '');
    await capture(visual.launched, 'system-map-selected-signal-platform');
  } finally {
    await closeVisualApp(visual);
  }
});

test('command-palette', async () => {
  const visual = await openVisualApp();
  try {
    await visual.launched.page.keyboard.press('Control+K');
    const palette = visual.launched.page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('searchbox', { name: 'Search memory' }).fill('signal-platform');
    await expect(palette.getByRole('button', {
      name: 'signal-platform, Repository',
      exact: true,
    })).toBeVisible();
    await capture(visual.launched, 'command-palette');
  } finally {
    await closeVisualApp(visual);
  }
});

test('partial-stale', async () => {
  const bundled = JSON.parse(
    await readFile(resolve(process.cwd(), 'resources/baseline-v2.json'), 'utf8'),
  ) as SnapshotV2;
  const snapshot: SnapshotV2 = {
    ...bundled,
    coverage: Object.fromEntries(Object.entries(bundled.coverage).map(([key, value]) => [
      key,
      key.endsWith(':repositories') ? { ...value, retrieval: 'stale' as const } : value,
    ])),
  };
  const visual = await openVisualApp({ snapshot });
  try {
    await expect(visual.launched.page.locator('[data-live-region="coverage"]')).toContainText('Partial coverage');
    await expect(visual.launched.page.locator('.coverage-dot[data-status="stale"]')).toHaveCount(9);
    await expect(visual.launched.page.locator('.source-dot[data-status="stale"]')).toHaveCount(1);
    await capture(visual.launched, 'partial-stale');
  } finally {
    await closeVisualApp(visual);
  }
});

test('minimum-window-collapsed-rail', async () => {
  const visual = await openVisualApp({ size: MINIMUM_SIZE });
  try {
    const nav = visual.launched.page.getByRole('navigation', { name: 'Memory navigation' });
    await expect(nav).toBeVisible();
    const bounds = await nav.boundingBox();
    expect(bounds?.width).toBeLessThanOrEqual(56);
    const dimensions = await visual.launched.page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scrollWidth).toBe(dimensions.clientWidth);
    await capture(visual.launched, 'minimum-window-collapsed-rail');
  } finally {
    await closeVisualApp(visual);
  }
});

test('reduced-motion-mode-switch', async () => {
  const visual = await openVisualApp();
  try {
    await visual.launched.page.getByRole('button', { name: 'Settings' }).click();
    const settings = visual.launched.page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Reduce motion' }).click();
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await visual.launched.page.getByRole('button', { name: 'System Map' }).click();
    await expect(visual.launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-reduced-motion', 'true');
    await expect(visual.launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-mode', 'blueprint');
    await capture(visual.launched, 'reduced-motion-mode-switch');
  } finally {
    await closeVisualApp(visual);
  }
});
