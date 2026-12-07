import { createHash } from 'node:crypto';

import { expect, test } from '@playwright/test';

import {
  advanceEffectsClock,
  advanceEffectsTransition,
  closeBuiltApp,
  expandNodeBrowser,
  launchBuiltApp,
} from './helpers';

async function capture(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
  testInfo: Parameters<Parameters<typeof test>[1]>[1],
  name: string,
  regression = true,
  suppressRefreshGlyph = false,
): Promise<Buffer> {
  const target = page.locator('.center-canvas');
  const refreshButton = page.locator('.snapshot-controls > button[aria-label="Refresh snapshot"]');
  const previousVisibility = suppressRefreshGlyph
    ? await refreshButton.evaluate((button: HTMLElement) => {
      const previous = button.style.visibility;
      button.style.visibility = 'hidden';
      return previous;
    })
    : undefined;
  const diagnostics = await page.getByTestId('github-memory-explorer').evaluate((root) => {
    const canvas = document.querySelector('[data-gme-effects-canvas="true"]');
    const fallback = document.querySelector<HTMLElement>('.sigma-memory-domain-halos');
    const fallbackStyle = fallback === null ? null : getComputedStyle(fallback);
    const alignment = (canvas as HTMLCanvasElement & {
      __gmeE2eAlignment?: {
        readonly fields?: readonly {
          readonly ordinal: number;
          readonly expected: { readonly x: number; readonly y: number };
          readonly actual: { readonly x: number; readonly y: number; readonly alpha: number; readonly visible: boolean } | null;
        }[];
      };
    } | null)?.__gmeE2eAlignment;
    return {
      status: root.getAttribute('data-effects-status'),
      tier: root.getAttribute('data-effects-tier'),
      activeRafs: root.getAttribute('data-effects-active-rafs'),
      fields: root.getAttribute('data-effects-fields'),
      streams: root.getAttribute('data-effects-streams'),
      ambient: root.getAttribute('data-effects-ambient'),
      bursts: root.getAttribute('data-effects-bursts'),
      canvasGeneration: canvas?.getAttribute('data-gme-effects-generation') ?? null,
      runtimeGeneration: canvas?.getAttribute('data-gme-effects-runtime-generation') ?? null,
      canvasOpacity: canvas instanceof HTMLElement ? getComputedStyle(canvas).opacity : null,
      fieldAlignment: alignment?.fields ?? null,
      fallback: fallbackStyle === null ? null : {
        inlineOpacity: fallback?.style.opacity ?? null,
        inlineVisibility: fallback?.style.visibility ?? null,
        opacity: fallbackStyle.opacity,
        visibility: fallbackStyle.visibility,
        transition: fallbackStyle.transition,
      },
    };
  });
  await testInfo.attach(`${name}-diagnostics.json`, {
    body: Buffer.from(`${JSON.stringify(diagnostics, null, 2)}\n`),
    contentType: 'application/json',
  });
  try {
    if (regression) {
      await expect(target).toHaveScreenshot(`${name}.png`, {
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
      });
    }
    const bytes = await target.screenshot({
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    });
    await testInfo.attach(`${name}-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.png`, {
      body: bytes,
      contentType: 'image/png',
    });
    return bytes;
  } finally {
    if (previousVisibility !== undefined) {
      await refreshButton.evaluate((button: HTMLElement, visibility) => {
        button.style.visibility = visibility;
      }, previousVisibility);
    }
  }
}

async function effectsCanvasBytes(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
): Promise<string> {
  return page.locator('[data-gme-effects-canvas="true"]').evaluate(
    (canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'),
  );
}

async function flushUntilEffectsReadyAtZero(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
): Promise<void> {
  const root = page.getByTestId('github-memory-explorer');
  const trace: Array<{ attempt: number; status: string | null; runtimeGeneration: string | null }> = [];
  for (let attempt = 0; attempt <= 40; attempt += 1) {
    await advanceEffectsClock(page, 0);
    const status = await root.getAttribute('data-effects-status');
    const runtimeGeneration = await page.locator('[data-gme-effects-canvas="true"]')
      .getAttribute('data-gme-effects-runtime-generation');
    trace.push({ attempt, status, runtimeGeneration });
    if (status === 'ready' && runtimeGeneration !== null) return;
    await page.waitForTimeout(10);
  }
  throw new Error(`Effects did not become ready under bounded zero-time flushing: ${JSON.stringify(trace)}`);
}

async function warmVisualSurfaceWithoutAdvancingEffectsClock(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
): Promise<void> {
  await page.mouse.move(1, 1);
  await page.evaluate(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await document.fonts.ready;
  });
  await page.waitForFunction(() => document.getAnimations({ subtree: true }).every(
    (animation) => animation.playState !== 'pending' && animation.playState !== 'running',
  ), undefined, { timeout: 2_000 });
  await page.locator('.center-canvas').screenshot({
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
}

test('manual selection clock captures exact 0, 240, and 480 ms frames', async ({}, testInfo) => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await flushUntilEffectsReadyAtZero(launched.page);
    await expect(root).toHaveAttribute('data-effects-status', 'ready');
    await expandNodeBrowser(launched.page);
    await launched.page.getByRole('button', { name: /signal-platform repository/u }).click();
    await warmVisualSurfaceWithoutAdvancingEffectsClock(launched.page);
    const frames: Buffer[] = [];
    await advanceEffectsClock(launched.page, 0);
    await advanceEffectsClock(launched.page, 0);
    frames.push(await capture(launched.page, testInfo, 'selection-0ms', true, true));
    for (const elapsed of [240, 480]) {
      await advanceEffectsClock(launched.page, elapsed);
      await advanceEffectsClock(launched.page, elapsed);
      await expect(root).toHaveAttribute('data-effects-status', 'ready');
      frames.push(await capture(launched.page, testInfo, `selection-${elapsed}ms`, true, true));
    }
    expect(new Set(frames.map((bytes) => createHash('sha256').update(bytes).digest('hex'))).size).toBe(3);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('dedicated System Map stays structurally stable across the effects clock', async () => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    await launched.page.keyboard.press('Control+2');
    await expect(launched.page.locator('[data-system-map-diagram="true"]')).toBeVisible();
    await expect(launched.page.locator('[data-system-map-view="true"] canvas')).toHaveCount(0);
    await warmVisualSurfaceWithoutAdvancingEffectsClock(launched.page);
    const signatures: unknown[] = [];
    const systemMap = launched.page.locator('[data-system-map-diagram="true"]');
    for (const now of [0, 130, 260]) {
      await advanceEffectsClock(launched.page, now);
      signatures.push(await systemMap.evaluate((element) => ({
        text: element.textContent,
        branches: element.querySelectorAll('[data-system-branch]').length,
        cables: element.querySelectorAll('[data-system-cables="true"]').length,
        canvases: element.querySelectorAll('canvas').length,
        selected: element.querySelectorAll('[data-selected="true"]').length,
        bounds: (() => {
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        })(),
      })));
    }
    expect(signatures[1]).toEqual(signatures[0]);
    expect(signatures[2]).toEqual(signatures[0]);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('Reduced Motion is byte stable across clock advances', async ({}, testInfo) => {
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    await launched.page.getByRole('button', { name: 'Settings' }).click();
    const settings = launched.page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Reduce motion' }).click();
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await capture(launched.page, testInfo, 'reduced-motion-static');
    const reducedBefore = await effectsCanvasBytes(launched.page);
    await advanceEffectsClock(launched.page, 3_000);
    await advanceEffectsClock(launched.page, 4_000);
    await capture(launched.page, testInfo, 'reduced-after', false);
    expect(await effectsCanvasBytes(launched.page)).toBe(reducedBefore);
  } finally {
    await closeBuiltApp(launched);
  }
});

for (const deviceScaleFactor of [1, 1.25, 1.5] as const) {
  test(`Ultra graph modes and dedicated System Map stay correct at DPR ${deviceScaleFactor}`, async ({}, testInfo) => {
    const launched = await launchBuiltApp({ effectsClock: 'manual', deviceScaleFactor });
    try {
      const root = launched.page.getByTestId('github-memory-explorer');
      await advanceEffectsClock(launched.page, 0);
      await launched.page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = launched.page.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
      await settings.getByRole('button', { name: 'Close settings' }).click();
      await expect(root).toHaveAttribute('data-effects-tier', 'ultra');

      await advanceEffectsClock(launched.page, 4_800);
      await capture(launched.page, testInfo, `galaxy-ultra-reactor-dpr-${deviceScaleFactor}`);
      await launched.page.getByRole('button', { name: 'System Map', exact: true }).click();
      await expect(launched.page.locator('[data-system-map-diagram="true"]')).toBeVisible();
      await expect(launched.page.locator('[data-system-map-view="true"] canvas')).toHaveCount(0);
      await capture(launched.page, testInfo, `system-map-dpr-${deviceScaleFactor}`, false);
    } finally {
      await closeBuiltApp(launched);
    }
  });
}
