import { _electron as electron, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { performance as nodePerformance } from 'node:perf_hooks';
import { resolve } from 'node:path';

import type { Entity } from '../../src/shared/contracts';
import { buildSearchIndex } from '../../src/renderer/app/search-index';
import { closeBuiltApp, expandNodeBrowser, launchBuiltApp } from './helpers';

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) throw new TypeError('Cannot calculate a percentile of an empty sample');
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

test('static performance instrumentation exposes real renderer and transition boundaries', () => {
  const app = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
  const sigma = readFileSync(resolve(process.cwd(), 'src/renderer/graph/SigmaGraphView.tsx'), 'utf8');
  expect(app).toContain("performance.mark('gme:snapshot-interactive')");
  expect(app).toContain("performance.mark('gme:graph-renderer-ready')");
  expect(app).toContain("performance.mark('gme:graph-layout-settled')");
  expect(app).toContain("performance.mark('gme:mode-transition-start')");
  expect(app).toContain("performance.mark('gme:mode-transition-complete')");
  expect(app).toContain('data-snapshot-interactive=');
  expect(app).toContain('data-graph-renderer-ready=');
  expect(app).toContain('data-graph-layout-settled=');
  expect(app).toContain('data-mode-transition=');
  expect(sigma).toContain('onRendererReady');
  expect(sigma).toContain('onTransitionStart');
  expect(sigma).toContain('onLayoutSettled');
  expect(sigma).toMatch(/let cancelled = false;[\s\S]*if \(cancelled/u);
});

test('static performance workload uses real pointer drag pan and named marks', () => {
  const source = readFileSync(resolve(process.cwd(), 'tests/e2e/performance.spec.ts'), 'utf8');
  const start = source.lastIndexOf('test(`five-second pan and zoom trace');
  const end = source.indexOf("test('selection reaches", start);
  const workload = source.slice(start, end);
  expect(workload).toContain('launched.page.mouse.down()');
  expect(workload).toContain('launched.page.mouse.move(');
  expect(workload).toContain('launched.page.mouse.up()');
  expect(workload).toContain('pointerMoves');
});

test('cold interactive launch uses three fresh profiles with median at most 1.5 seconds', async () => {
  test.setTimeout(30_000);
  const samples: Array<{
    totalMs: number;
    electronLaunchMs: number;
    postElectronReadyMs: number;
    markCount: number;
  }> = [];
  for (let index = 0; index < 3; index += 1) {
    const started = nodePerformance.now();
    let electronLaunchMs = Number.NaN;
    const launched = await launchBuiltApp({
      launchElectron: async (options) => {
        const processStarted = nodePerformance.now();
        const app = await electron.launch(options);
        electronLaunchMs = nodePerformance.now() - processStarted;
        return app;
      },
    });
    try {
      const root = launched.page.getByTestId('github-memory-explorer');
      await expect(root).toHaveAttribute('data-snapshot-interactive', 'true');
      const markCount = await launched.page.evaluate(() => (
        window.performance.getEntriesByName('gme:snapshot-interactive', 'mark').length
      ));
      const totalMs = nodePerformance.now() - started;
      samples.push({
        totalMs,
        electronLaunchMs,
        postElectronReadyMs: totalMs - electronLaunchMs,
        markCount,
      });
    } finally {
      await closeBuiltApp(launched);
    }
  }
  console.log(`COLD_LAUNCH_BREAKDOWN ${JSON.stringify(samples)}`);
  expect(samples.every((sample) => sample.markCount === 1)).toBe(true);
  expect(percentile(samples.map((sample) => sample.totalMs), 0.5)).toBeLessThanOrEqual(1_500);
  const outliers = samples.filter((sample) => sample.totalMs > 1_500);
  console.log(`COLD_LAUNCH_OUTLIERS ${JSON.stringify(outliers)}`);
  expect(outliers.length).toBeLessThanOrEqual(1);
});

test('graph is stable within 900 ms after renderer readiness', async () => {
  const launched = await launchBuiltApp();
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await expect(root).toHaveAttribute('data-graph-renderer-ready', 'galaxy');
    await expect(root).toHaveAttribute('data-graph-layout-settled', 'galaxy');
    const elapsed = await launched.page.evaluate(() => {
      const ready = window.performance.getEntriesByName('gme:graph-renderer-ready', 'mark').at(-1);
      const settled = window.performance.getEntriesByName('gme:graph-layout-settled', 'mark').at(-1);
      if (ready === undefined || settled === undefined) throw new Error('Graph lifecycle marks are unavailable');
      return settled.startTime - ready.startTime;
    });
    expect(elapsed).toBeGreaterThanOrEqual(0);
    expect(elapsed).toBeLessThanOrEqual(900);
  } finally {
    await closeBuiltApp(launched);
  }
});

for (const quality of ['auto', 'ultra'] as const) {
test(`five-second pan and zoom trace keeps Auto/Ultra limits for ${quality}`, async () => {
  test.setTimeout(15_000);
  const launched = await launchBuiltApp();
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    if (quality === 'ultra') {
      await launched.page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = launched.page.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
      await settings.getByRole('button', { name: 'Close settings' }).click();
    }
    await expect(root).toHaveAttribute('data-effects-preference', quality);
    await expect(root).toHaveAttribute('data-graph-layout-settled', 'galaxy');
    await expect(launched.page.getByRole('button', { name: 'Zoom in' })).toBeEnabled();
    const graph = launched.page.locator('.github-memory-graph').first();
    const bounds = await graph.boundingBox();
    if (bounds === null) throw new Error('Real graph canvas has no pointer bounds');
    await launched.page.evaluate(() => {
      const graphElement = document.querySelector<HTMLElement>('.github-memory-graph');
      if (graphElement === null) throw new Error('Real graph pointer surface is unavailable');
      const trace = { samples: [] as number[], observedTiers: [] as string[], longTasks: [] as number[], done: false, pointerDowns: 0, pointerMoves: 0 };
      const longTaskObserver = new PerformanceObserver((list) => {
        trace.longTasks.push(...list.getEntries().map((entry) => entry.duration));
      });
      longTaskObserver.observe({ type: 'longtask' });
      graphElement.addEventListener('pointerdown', () => { trace.pointerDowns += 1; });
      graphElement.addEventListener('pointermove', () => { trace.pointerMoves += 1; });
      const started = window.performance.now();
      let previous = started;
      const frame = (now: number) => {
        trace.samples.push(now - previous);
        const tier = document.querySelector('[data-testid="github-memory-explorer"]')
          ?.getAttribute('data-effects-tier');
        if (tier !== null && tier !== undefined) trace.observedTiers.push(tier);
        previous = now;
        if (now - started < 5_000) {
          requestAnimationFrame(frame);
          return;
        }
        trace.samples = trace.samples.slice(1);
        longTaskObserver.disconnect();
        trace.done = true;
      };
      (window as unknown as { __gmePerformanceTrace: typeof trace }).__gmePerformanceTrace = trace;
      requestAnimationFrame(frame);
    });
    const workloadStarted = nodePerformance.now();
    let iteration = 0;
    while (nodePerformance.now() - workloadStarted < 5_000) {
      const direction = iteration % 2 === 0 ? 1 : -1;
      const startX = bounds.x + bounds.width * (direction > 0 ? 0.35 : 0.65);
      const endX = bounds.x + bounds.width * (direction > 0 ? 0.65 : 0.35);
      const y = bounds.y + bounds.height * (0.45 + (iteration % 3) * 0.05);
      await launched.page.mouse.move(startX, y);
      await launched.page.mouse.down();
      await launched.page.mouse.move(endX, y + direction * 18, { steps: 6 });
      await launched.page.mouse.up();
      await launched.page.getByRole('button', { name: iteration % 2 === 0 ? 'Zoom in' : 'Zoom out' }).click();
      iteration += 1;
    }
    await expect.poll(() => launched.page.evaluate(() => (
      (window as unknown as { __gmePerformanceTrace: { done: boolean } }).__gmePerformanceTrace.done
    ))).toBe(true);
    const trace = await launched.page.evaluate(() => (
      (window as unknown as { __gmePerformanceTrace: {
        samples: number[];
        pointerDowns: number;
        pointerMoves: number;
        observedTiers: string[];
        longTasks: number[];
      } }).__gmePerformanceTrace
    ));
    expect(trace.pointerDowns).toBeGreaterThan(0);
    expect(trace.pointerMoves).toBeGreaterThan(trace.pointerDowns);
    expect(trace.samples.length).toBeGreaterThan(200);
    expect(percentile(trace.samples, 0.5)).toBeLessThanOrEqual(16.7);
    expect(percentile(trace.samples, 0.95)).toBeLessThanOrEqual(33.3);
    expect(Math.max(0, ...trace.longTasks)).toBeLessThanOrEqual(100);
    expect(trace.observedTiers.length).toBeGreaterThan(0);
    if (quality === 'ultra') expect(new Set(trace.observedTiers)).toEqual(new Set(['ultra']));
  } finally {
    await closeBuiltApp(launched);
  }
});
}

test('selection reaches the rendered ExplorerStore state within 50 ms', async () => {
  const launched = await launchBuiltApp();
  try {
    await expandNodeBrowser(launched.page);
    const elapsed = await launched.page.evaluate(async () => new Promise<number>((resolve, reject) => {
      const root = document.querySelector<HTMLElement>('[data-testid="github-memory-explorer"]');
      const button = document.querySelector<HTMLButtonElement>('button[aria-label="signal-platform repository"]');
      if (root === null || button === null) {
        reject(new Error('Real selection surfaces are unavailable'));
        return;
      }
      const started = window.performance.now();
      const timeout = window.setTimeout(() => {
        observer.disconnect();
        reject(new Error('Selection did not reach the rendered store state'));
      }, 250);
      const observer = new MutationObserver(() => {
        if (!root.dataset.selectedEntity?.startsWith('repository:')) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(window.performance.now() - started);
      });
      observer.observe(root, { attributes: true, attributeFilter: ['data-selected-entity'] });
      button.click();
    }));
    expect(elapsed).toBeLessThanOrEqual(50);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('dedicated System Map settles without a graph crossfade', async () => {
  const launched = await launchBuiltApp();
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await expect(root).toHaveAttribute('data-graph-layout-settled', 'galaxy');
    await launched.page.evaluate(() => {
      window.performance.clearMarks('gme:mode-transition-start');
      window.performance.clearMarks('gme:mode-transition-complete');
    });
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    await expect(root).toHaveAttribute('data-mode', 'blueprint');
    await expect(root).toHaveAttribute('data-graph-layout-settled', 'blueprint');
    await expect(launched.page.locator('[data-system-map-diagram="true"]')).toBeVisible();
    await expect(launched.page.locator('[data-system-map-view="true"] canvas')).toHaveCount(0);
    const transitionMarks = await launched.page.evaluate(() => ({
      starts: window.performance.getEntriesByName('gme:mode-transition-start', 'mark').length,
      completions: window.performance.getEntriesByName('gme:mode-transition-complete', 'mark').length,
    }));
    expect(transitionMarks).toEqual({ starts: 0, completions: 0 });
  } finally {
    await closeBuiltApp(launched);
  }
});

test('10,000-entity local search p95 is at most 100 ms', () => {
  const entities: Entity[] = Array.from({ length: 10_000 }, (_, index) => ({
    id: `file:${index.toString(16).padStart(20, '0')}`,
    type: 'file',
    label: `safe module ${index}`,
    confidence: 'confirmed',
    sourceRef: `source:${index.toString(16).padStart(20, '0')}`,
    path: `src/domain-${index % 100}/module-${index}.ts`,
  }));
  const index = buildSearchIndex(entities);
  expect(index.size).toBe(10_000);
  const samples = Array.from({ length: 30 }, (_, run) => {
    const started = nodePerformance.now();
    const results = index.search(`module ${9_000 + run}`);
    const elapsed = nodePerformance.now() - started;
    expect(results.length).toBeGreaterThan(0);
    return elapsed;
  });
  expect(percentile(samples, 0.95)).toBeLessThanOrEqual(100);
});

test('deterministic refresh introduces no renderer long task above 100 ms', async () => {
  const launched = await launchBuiltApp();
  try {
    const measurement = await launched.page.evaluate(async () => {
      const supported = PerformanceObserver.supportedEntryTypes.includes('longtask');
      if (!supported) return { supported, terminal: '', elapsed: 0, durations: [] as number[] };
      const live = document.querySelector<HTMLOutputElement>('[data-live-region="refresh"]');
      const refresh = document.querySelector<HTMLButtonElement>('button[aria-label="Refresh snapshot"]');
      if (live === null || refresh === null) throw new Error('Real refresh surfaces are unavailable');
      const entries: { readonly startTime: number; readonly duration: number }[] = [];
      const observer = new PerformanceObserver((list) => {
        entries.push(...list.getEntries().map((entry) => ({
          startTime: entry.startTime,
          duration: entry.duration,
        })));
      });
      observer.observe({ type: 'longtask', buffered: true });
      const started = window.performance.now();
      refresh.click();
      while (!/Refresh (?:complete|partial)/u.test(live.textContent ?? '')) {
        if (window.performance.now() - started > 5_000) throw new Error('Deterministic refresh did not finish');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const completed = window.performance.now();
      observer.disconnect();
      return {
        supported,
        terminal: live.textContent ?? '',
        elapsed: window.performance.now() - started,
        durations: entries
          .filter((entry) => entry.startTime >= started && entry.startTime <= completed)
          .map((entry) => entry.duration),
      };
    });
    expect(measurement.supported).toBe(true);
    expect(measurement.terminal).toMatch(/Refresh (?:complete|partial)/u);
    expect(measurement.elapsed).toBeGreaterThan(0);
    expect(Math.max(0, ...measurement.durations)).toBeLessThanOrEqual(100);
  } finally {
    await closeBuiltApp(launched);
  }
});
