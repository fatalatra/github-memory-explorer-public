import { expect, test } from '@playwright/test';

import { MODE_EFFECT_PROFILES } from '../../src/renderer/effects/mode-effect-profile';
import { createPixiEffectsLayer } from '../../src/renderer/effects/pixi-effects-layer';
import type {
  EffectsLayerHostPort,
  PixiRuntimePort,
} from '../../src/renderer/effects/pixi-runtime-port';

import {
  advanceEffectsClock,
  advanceEffectsTransition,
  closeBuiltApp,
  expandNodeBrowser,
  launchBuiltApp,
} from './helpers';

const ULTRA_CAPS = Object.freeze({ fields: 8, streams: 32, ambient: 800, bursts: 64 });
const BALANCED_CAPS = Object.freeze({ fields: 4, streams: 12, ambient: 240, bursts: 20 });

async function diagnostics(page: Awaited<ReturnType<typeof launchBuiltApp>>['page']) {
  return page.getByTestId('github-memory-explorer').evaluate((root) => ({
    status: root.getAttribute('data-effects-status'),
    tier: root.getAttribute('data-effects-tier'),
    rafs: Number(root.getAttribute('data-effects-active-rafs')),
    fields: Number(root.getAttribute('data-effects-fields')),
    streams: Number(root.getAttribute('data-effects-streams')),
    ambient: Number(root.getAttribute('data-effects-ambient')),
    bursts: Number(root.getAttribute('data-effects-bursts')),
    effectsCanvases: document.querySelectorAll('[data-gme-effects-canvas="true"]').length,
    fallbackCanvases: document.querySelectorAll('.sigma-memory-domain-halos').length,
  }));
}

async function advanceUntilEffectsReady(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
): Promise<number> {
  const root = page.getByTestId('github-memory-explorer');
  const trace: Array<{ now: number; status: string | null }> = [];
  for (let now = 0; now <= 640; now += 16) {
    await advanceEffectsClock(page, now);
    const status = await root.getAttribute('data-effects-status');
    trace.push({ now, status });
    if (status === 'ready') return now;
    await page.waitForTimeout(10);
  }
  throw new Error(`Effects did not become ready under bounded manual-clock pumping: ${JSON.stringify(trace)}`);
}

test('50 mode switches keep one runtime, one fallback, one RAF, and bounded pools', async () => {
  test.setTimeout(120_000);
  const launched = await launchBuiltApp({ effectsClock: 'manual' });
  try {
    await advanceEffectsClock(launched.page, 0);
    const root = launched.page.getByTestId('github-memory-explorer');
    await launched.page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = launched.page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await expect(root).toHaveAttribute('data-effects-tier', 'ultra');
    await launched.page.evaluate(() => {
      const originalAdd = EventTarget.prototype.addEventListener;
      const originalRemove = EventTarget.prototype.removeEventListener;
      const counters = { added: 0, removed: 0 };
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (type === 'webglcontextlost' || type === 'webglcontextrestored') counters.added += 1;
        return originalAdd.call(this, type, listener, options);
      };
      EventTarget.prototype.removeEventListener = function (type, listener, options) {
        if (type === 'webglcontextlost' || type === 'webglcontextrestored') counters.removed += 1;
        return originalRemove.call(this, type, listener, options);
      };
      (window as unknown as { __gmeStressListeners: typeof counters }).__gmeStressListeners = counters;
    });
    let clock = 0;
    const maxima = { fields: 0, streams: 0, ambient: 0, bursts: 0 };
    for (let index = 0; index < 50; index += 1) {
      const mode = ['Orbit Map', 'System Map'][index % 2];
      await launched.page.getByRole('button', { name: mode, exact: true }).click();
      await advanceEffectsTransition(launched.page, clock, clock + 260);
      clock += 260;
      const value = await diagnostics(launched.page);
      const graphCanvasCount = mode === 'System Map' ? 0 : 1;
      expect(value.effectsCanvases).toBe(graphCanvasCount);
      expect(value.fallbackCanvases).toBe(graphCanvasCount);
      expect(value.rafs).toBeLessThanOrEqual(1);
      for (const key of Object.keys(maxima) as Array<keyof typeof maxima>) {
        maxima[key] = Math.max(maxima[key], value[key]);
      }
    }
    expect(maxima.fields).toBeLessThanOrEqual(ULTRA_CAPS.fields);
    expect(maxima.streams).toBeLessThanOrEqual(ULTRA_CAPS.streams);
    expect(maxima.ambient).toBeLessThanOrEqual(ULTRA_CAPS.ambient);
    expect(maxima.bursts).toBeLessThanOrEqual(ULTRA_CAPS.bursts);
    await launched.page.getByRole('button', { name: 'Orbit Map', exact: true }).click();
    await advanceEffectsTransition(launched.page, clock, clock + 260);
    const finalGraph = await diagnostics(launched.page);
    expect(finalGraph.effectsCanvases).toBe(1);
    expect(finalGraph.fallbackCanvases).toBe(1);
    const listeners = await launched.page.evaluate(() => (
      (window as unknown as { __gmeStressListeners: { added: number; removed: number } }).__gmeStressListeners
    ));
    expect(listeners.added).toBeGreaterThan(0);
    expect(listeners.added - listeners.removed).toBe(0);
  } finally {
    await closeBuiltApp(launched);
  }
});

for (const failure of ['init', 'render'] as const) {
  test(`${failure} failure leaves Sigma search, filters, Inspector, Refresh, and selection functional`, async () => {
    const launched = await launchBuiltApp({ effectsClock: 'manual', effectsFailure: failure });
    try {
      await advanceEffectsClock(launched.page, 0);
      const root = launched.page.getByTestId('github-memory-explorer');
      if (failure === 'init') await expect(root).toHaveAttribute('data-effects-status', 'disabled');
      await expandNodeBrowser(launched.page);
      await launched.page.getByRole('button', { name: /signal-platform repository/u }).click();
      await advanceEffectsClock(launched.page, 16);
      await expect(root).toHaveAttribute('data-effects-status', 'disabled');
      await expect(root).toHaveAttribute('data-selected-entity', /^repository:/u);
      await expect(launched.page.getByRole('complementary', { name: /Inspector/u })).toBeVisible();
      await launched.page.getByRole('button', { name: 'Scope domain AI / Memory' }).click();
      await expect(root).toHaveAttribute('data-structural-scope', /^domain:/u);
      await launched.page.getByRole('button', { name: 'Refresh snapshot' }).click();
      await expect(launched.page.locator('[data-live-region="refresh"]')).toContainText(/Refresh (?:complete|partial)/u);
      await launched.page.keyboard.press('Control+K');
      await expect(launched.page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    } finally {
      await closeBuiltApp(launched);
    }
  });
}

test('destroy during delayed Pixi import cannot resurrect a canvas or runtime', async () => {
  let resolveRuntime!: (runtime: PixiRuntimePort) => void;
  const delayedRuntime = new Promise<PixiRuntimePort>((resolvePromise) => {
    resolveRuntime = resolvePromise;
  });
  let runtimeDestroyCount = 0;
  let canvasCreateCount = 0;
  let canvasKillCount = 0;
  const liveLayers = new Set<string>();
  const canvas = {
    style: {},
    tabIndex: 0,
    setAttribute: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  } as unknown as HTMLCanvasElement;
  const host: EffectsLayerHostPort = {
    createCanvas(id) {
      canvasCreateCount += 1;
      liveLayers.add(id);
      return canvas;
    },
    killLayer(id) {
      canvasKillCount += 1;
      liveLayers.delete(id);
    },
    on: () => undefined,
    off: () => undefined,
    getDimensions: () => ({ width: 800, height: 600 }),
    getRenderParams: () => ({ pixelRatio: 1 }),
    graphToViewport: (point) => point,
    scaleSize: (size) => size,
  };
  const runtime: PixiRuntimePort = {
    resize: () => undefined,
    render: () => undefined,
    getDiagnostics: () => ({
      poolCounts: { fields: 0, streams: 0, ambient: 0, bursts: 0 },
      maxCoordinateDriftCssPx: 0,
    }),
    destroy: () => { runtimeDestroyCount += 1; },
  };
  const layer = createPixiEffectsLayer({
    runtimeFactory: { create: async () => delayedRuntime },
    profiles: MODE_EFFECT_PROFILES,
    isCurrent: () => true,
  });

  const mounting = layer.mount(host);
  expect(layer.status).toBe('initializing');
  expect(canvasCreateCount).toBe(1);
  expect(liveLayers.size).toBe(1);
  layer.destroy();
  expect(layer.status).toBe('destroyed');
  expect(canvasKillCount).toBe(1);
  expect(liveLayers.size).toBe(0);

  resolveRuntime(runtime);
  await mounting;
  await Promise.resolve();
  expect(runtimeDestroyCount).toBe(1);
  expect(canvasCreateCount).toBe(1);
  expect(canvasKillCount).toBe(1);
  expect(liveLayers.size).toBe(0);
  expect(layer.status).toBe('destroyed');
});
