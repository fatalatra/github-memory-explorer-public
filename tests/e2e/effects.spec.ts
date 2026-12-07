import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { e2eNetworkAttemptJournalPath } from '../../src/main/runtime-policy';
import {
  advanceEffectsClock,
  advanceEffectsTransition,
  closeBuiltApp,
  createE2eUserDataDirectory,
  expandNodeBrowser,
  launchBuiltApp,
  removeE2eUserDataDirectory,
} from './helpers';

interface E2eAlignmentSnapshot {
  readonly selected: {
    readonly sigma: { readonly x: number; readonly y: number };
    readonly effect: { readonly x: number; readonly y: number };
  } | null;
  readonly streams: readonly {
    readonly sigmaSource: { readonly x: number; readonly y: number };
    readonly sigmaTarget: { readonly x: number; readonly y: number };
    readonly effectSource: { readonly x: number; readonly y: number };
    readonly effectTarget: { readonly x: number; readonly y: number };
    readonly packetActual: { readonly x: number; readonly y: number };
    readonly packetExpected: { readonly x: number; readonly y: number };
  }[];
}

function drift(left: { x: number; y: number }, right: { x: number; y: number }): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

async function expectIndependentAlignment(page: Page): Promise<void> {
  const snapshot = await page.locator('[data-gme-effects-canvas="true"]').evaluate(
    (canvas) => (canvas as HTMLCanvasElement & { __gmeE2eAlignment?: E2eAlignmentSnapshot }).__gmeE2eAlignment,
  );
  expect(snapshot, 'strictly gated rendered alignment seam').toBeDefined();
  expect(snapshot!.selected).not.toBeNull();
  expect(drift(snapshot!.selected!.sigma, snapshot!.selected!.effect)).toBeLessThanOrEqual(1.5);
  expect(snapshot!.streams.length).toBeGreaterThan(0);
  for (const stream of snapshot!.streams) {
    expect(drift(stream.sigmaSource, stream.effectSource)).toBeLessThanOrEqual(1.5);
    expect(drift(stream.sigmaTarget, stream.effectTarget)).toBeLessThanOrEqual(1.5);
    expect(drift(stream.packetExpected, stream.packetActual)).toBeLessThanOrEqual(1.5);
  }
}

const graph = (page: Awaited<ReturnType<typeof launchBuiltApp>>['page']) =>
  page.locator('[data-layout-mode="galaxy"] .github-memory-graph');

async function selectSignalPlatform(page: Awaited<ReturnType<typeof launchBuiltApp>>['page']): Promise<string> {
  await expandNodeBrowser(page);
  await page.getByRole('button', { name: /signal-platform repository/u }).click();
  return (await page.getByTestId('github-memory-explorer').getAttribute('data-selected-entity'))!;
}

test('Pixi is a presentation-only layer below Sigma labels', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    const canvas = graph(launched.page).locator(':scope > [data-gme-effects-canvas="true"]');
    await expect(canvas).toHaveCount(1);
    await expect(canvas).toHaveAttribute('aria-hidden', 'true');
    await expect(canvas).toHaveAttribute('tabindex', '-1');
    await expect(canvas).toHaveCSS('pointer-events', 'none');
    expect(await graph(launched.page).evaluate((host) => {
      const children = [...host.children];
      return children.indexOf(host.querySelector('[data-gme-effects-canvas="true"]')!)
        < children.indexOf(host.querySelector('.sigma-labels')!);
    })).toBe(true);
  } finally {
    await closeBuiltApp(launched);
  }
});

for (const failure of ['none', 'init', 'render'] as const) {
  test(`Sigma selection is identical when effects failure is ${failure}`, async () => {
    const launched = await launchBuiltApp({ effectsClock: 'manual', effectsFailure: failure });
    try {
      await advanceEffectsClock(launched.page, 0);
      expect(await selectSignalPlatform(launched.page)).toMatch(/^repository:/u);
      await advanceEffectsClock(launched.page, 16);
      await expect(launched.page.getByTestId('github-memory-explorer'))
        .toHaveAttribute('data-selected-entity', /^repository:/u);
      await expect(launched.page.getByTestId('github-memory-explorer'))
        .toHaveAttribute('data-effects-status', failure === 'none' ? 'ready' : 'disabled');
    } finally {
      await closeBuiltApp(launched);
    }
  });
}

test('context loss exposes fallback synchronously, times out, and never changes selection', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    const selected = await selectSignalPlatform(launched.page);
    const presentation = await graph(launched.page).evaluate((host) => {
      const effects = host.querySelector<HTMLCanvasElement>('[data-gme-effects-canvas="true"]')!;
      effects.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      const fallback = host.querySelector<HTMLElement>('.sigma-memory-domain-halos')!;
      return { fallbackOpacity: getComputedStyle(fallback).opacity, canvasCount: host.querySelectorAll('[data-gme-effects-canvas="true"]').length };
    });
    expect(Number(presentation.fallbackOpacity)).toBeGreaterThan(0.99);
    expect(presentation.canvasCount).toBe(1);
    await expect(launched.page.getByTestId('github-memory-explorer')).toHaveAttribute('data-selected-entity', selected);
    await launched.page.waitForTimeout(3_050);
    await expect(launched.page.getByTestId('github-memory-explorer')).toHaveAttribute('data-effects-status', 'disabled');
    await expect(graph(launched.page).locator('.sigma-memory-domain-halos')).toHaveCSS('opacity', '1');
  } finally {
    await closeBuiltApp(launched);
  }
});

test('one context restore rebuilds once and a second restore cannot add a runtime canvas', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    const canvas = graph(launched.page).locator('[data-gme-effects-canvas="true"]');
    const original = await canvas.elementHandle();
    const originalCanvasGeneration = await canvas.getAttribute('data-gme-effects-generation');
    const originalRuntimeGeneration = await canvas.getAttribute('data-gme-effects-runtime-generation');
    await canvas.evaluate((value: HTMLCanvasElement) => {
      const context = value.getContext('webgl2') ?? value.getContext('webgl');
      const extension = context?.getExtension('WEBGL_lose_context');
      if (extension === null || extension === undefined) throw new Error('WEBGL_lose_context unavailable');
      (value as HTMLCanvasElement & { __gmeLoseContext?: WEBGL_lose_context }).__gmeLoseContext = extension;
      extension.loseContext();
    });
    await expect(launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-effects-status', 'context-lost');
    await canvas.evaluate((value: HTMLCanvasElement) => {
      const extension = (value as HTMLCanvasElement & { __gmeLoseContext?: WEBGL_lose_context }).__gmeLoseContext;
      if (extension === undefined) throw new Error('WEBGL_lose_context handle was not retained');
      extension.restoreContext();
    });
    await expect(launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-effects-status', 'initializing');
    await advanceEffectsClock(launched.page, 16);
    await expect(launched.page.getByTestId('github-memory-explorer'))
      .toHaveAttribute('data-effects-status', 'ready');
    const replacement = await canvas.elementHandle();
    expect(await original!.evaluate((oldCanvas) => oldCanvas.isConnected)).toBe(false);
    expect(await original!.evaluate((oldCanvas, newCanvas) => oldCanvas !== newCanvas, replacement)).toBe(true);
    await expect(canvas).toHaveAttribute(
      'data-gme-effects-generation',
      String(Number(originalCanvasGeneration) + 1),
    );
    await expect(canvas).toHaveAttribute(
      'data-gme-effects-runtime-generation',
      String(Number(originalRuntimeGeneration) + 1),
    );
    const restoredCanvasGeneration = await canvas.getAttribute('data-gme-effects-generation');
    const restoredRuntimeGeneration = await canvas.getAttribute('data-gme-effects-runtime-generation');
    await canvas.dispatchEvent('webglcontextrestored');
    await advanceEffectsClock(launched.page, 32);
    await expect(canvas).toHaveCount(1);
    const afterSecondRestore = await canvas.elementHandle();
    expect(await replacement!.evaluate((restoredCanvas, currentCanvas) => restoredCanvas === currentCanvas, afterSecondRestore)).toBe(true);
    await expect(canvas).toHaveAttribute('data-gme-effects-generation', restoredCanvasGeneration!);
    await expect(canvas).toHaveAttribute('data-gme-effects-runtime-generation', restoredRuntimeGeneration!);
  } finally {
    await closeBuiltApp(launched);
  }
});

for (const deviceScaleFactor of [1, 1.25, 1.5] as const) {
  test(`DPR ${deviceScaleFactor} uses the actual renderer scale and stays aligned`, async () => {
    const launched = await launchBuiltApp({ effectsClock: 'manual', deviceScaleFactor });
    try {
      await advanceEffectsClock(launched.page, 0);
      const root = launched.page.getByTestId('github-memory-explorer');
      const effects = graph(launched.page).locator('[data-gme-effects-canvas="true"]');
      await launched.page.getByRole('button', { name: 'Settings' }).click();
      let settings = launched.page.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
      await expect(root).toHaveAttribute('data-effects-tier', 'ultra');
      const ratio = await effects.evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.getBoundingClientRect().width);
      expect(ratio).toBeCloseTo(Math.min(deviceScaleFactor, 1.5), 1);
      expect(Number(await root.getAttribute('data-effects-max-coordinate-drift'))).toBeLessThanOrEqual(1.5);
      await settings.getByRole('button', { name: 'Close settings' }).click();

      await selectSignalPlatform(launched.page);
      await advanceEffectsClock(launched.page, 16);
      await expectIndependentAlignment(launched.page);
      let clock = 16;
      for (const action of ['Zoom in', 'Zoom out', 'Fit graph'] as const) {
        await launched.page.getByRole('button', { name: action }).click();
        await advanceEffectsTransition(launched.page, clock + 16, clock + 276);
        clock += 276;
        await expectIndependentAlignment(launched.page);
        expect(Number(await root.getAttribute('data-effects-max-coordinate-drift'))).toBeLessThanOrEqual(1.5);
      }
      const bounds = await graph(launched.page).boundingBox();
      expect(bounds).not.toBeNull();
      await launched.page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      await launched.page.mouse.down();
      await launched.page.mouse.move(bounds!.x + bounds!.width / 2 + 48, bounds!.y + bounds!.height / 2 + 32, { steps: 4 });
      await launched.page.mouse.up();
      await advanceEffectsClock(launched.page, clock += 16);
      await expectIndependentAlignment(launched.page);
      await launched.page.keyboard.press('0');
      await advanceEffectsTransition(launched.page, clock + 16, clock + 276);
      clock += 276;
      await expectIndependentAlignment(launched.page);
      await launched.page.keyboard.press('f');
      await advanceEffectsTransition(launched.page, clock + 16, clock + 276);
      clock += 276;
      await expectIndependentAlignment(launched.page);
      expect(Number(await root.getAttribute('data-effects-max-coordinate-drift'))).toBeLessThanOrEqual(1.5);
    } finally {
      await closeBuiltApp(launched);
    }
  });
}

test('Balanced caps Pixi at DPR 1.0 after deterministic Auto downgrade', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual', deviceScaleFactor: 1.5 });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    const effects = graph(launched.page).locator('[data-gme-effects-canvas="true"]');
    await advanceEffectsClock(launched.page, 0);
    await expect(root).toHaveAttribute('data-effects-preference', 'auto');
    for (let now = 100; now <= 3_400; now += 100) await advanceEffectsClock(launched.page, now);
    await expect(root).toHaveAttribute('data-effects-tier', 'balanced');
    const balancedRatio = await effects.evaluate(
      (canvas: HTMLCanvasElement) => canvas.width / canvas.getBoundingClientRect().width,
    );
    expect(balancedRatio).toBeCloseTo(1, 1);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('effects never create network attempts or renderer HTTP(S) resources', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    await advanceEffectsClock(launched.page, 480);
    const journal = JSON.parse(
      await readFile(e2eNetworkAttemptJournalPath(launched.userDataDirectory), 'utf8'),
    ) as { blockedRemoteRequestAttempts: number };
    expect(journal.blockedRemoteRequestAttempts).toBe(0);
    expect(await launched.page.evaluate(() => performance.getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => /^https?:/u.test(name)))).toEqual([]);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('launch helper scrubs inherited effects controls for realtime and none', async () => {
  const originalClock = process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK;
  const originalFailure = process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE;
  const userDataDirectory = await createE2eUserDataDirectory();
  let capturedEnvironment: NodeJS.ProcessEnv | undefined;
  const failingApp = {
    firstWindow: async () => { throw new Error('capture environment'); },
    close: async () => undefined,
  } as unknown as ElectronApplication;
  process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK = 'manual';
  process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE = 'render';
  try {
    await expect(launchBuiltApp({
      userDataDirectory,
      cleanupUserData: false,
      effectsClock: 'realtime',
      effectsFailure: 'none',
      launchElectron: async (options) => {
        capturedEnvironment = options.env;
        return failingApp;
      },
    })).rejects.toThrow(/capture environment/u);
    expect(capturedEnvironment?.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK).toBeUndefined();
    expect(capturedEnvironment?.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE).toBeUndefined();
  } finally {
    if (originalClock === undefined) delete process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK;
    else process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK = originalClock;
    if (originalFailure === undefined) delete process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE;
    else process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE = originalFailure;
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});
