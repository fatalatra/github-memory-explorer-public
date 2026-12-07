import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { SnapshotV2 } from '../../src/shared/contracts';
import {
  closeBuiltApp,
  createE2eUserDataDirectory,
  expandNodeBrowser,
  launchBuiltApp,
  removeE2eUserDataDirectory,
  seedE2eSnapshots,
} from './helpers';

async function expectEffectsPresentation(
  page: Awaited<ReturnType<typeof launchBuiltApp>>['page'],
  mode: 'galaxy',
): Promise<void> {
  const root = page.getByTestId('github-memory-explorer');
  await expect(root).toHaveAttribute('data-graph-layout-settled', mode);
  await expect(root).toHaveAttribute('data-effects-preference', /^(auto|ultra)$/u);
  await expect(root).toHaveAttribute('data-effects-tier', /^(ultra|balanced)$/u);
  await expect(root).toHaveAttribute('data-effects-status', 'ready');
  await expect(root).toHaveAttribute('data-effects-errors', '0');
  await expect(root).toHaveAttribute('data-effects-motion-state', /^(idle|active|transitioning|paused)$/u);
  await expect(root).toHaveAttribute('data-effects-active-rafs', /^(0|1)$/u);
  for (const attribute of [
    'data-effects-fields',
    'data-effects-streams',
    'data-effects-ambient',
    'data-effects-bursts',
  ]) {
    await expect(root).toHaveAttribute(attribute, /^\d+$/u);
  }

  const graph = page.locator(`[data-layout-mode="${mode}"] .github-memory-graph`);
  await expect(graph).toHaveAttribute('role', 'img');
  await expect(graph).toHaveAttribute('aria-label', /\S/u);
  const effectsCanvas = graph.locator(':scope > [data-gme-effects-canvas="true"]');
  const fallbackCanvas = graph.locator(':scope > .sigma-memory-domain-halos');
  await expect(effectsCanvas).toHaveCount(1);
  await expect(fallbackCanvas).toHaveCount(1);
  await expect(effectsCanvas).toHaveAttribute('aria-hidden', 'true');
  await expect(effectsCanvas).toHaveAttribute('tabindex', '-1');
  await expect(effectsCanvas).toHaveCSS('pointer-events', 'none');

  const activeLayerCount = async (): Promise<number> => graph.evaluate((element) => {
    const effects = element.querySelector<HTMLElement>('[data-gme-effects-canvas="true"]')!;
    const fallback = element.querySelector<HTMLElement>('.sigma-memory-domain-halos')!;
    return [effects, fallback]
      .filter((canvas) => Number.parseFloat(getComputedStyle(canvas).opacity) > 0.01).length;
  });
  await expect.poll(activeLayerCount).toBe(1);
  const presentation = await graph.evaluate((element) => {
    const effects = element.querySelector<HTMLElement>('[data-gme-effects-canvas="true"]')!;
    const labels = element.querySelector<HTMLElement>('.sigma-labels')!;
    return {
      presentationZ: Number.parseInt(getComputedStyle(effects).zIndex, 10),
      labelsZ: Number.parseInt(getComputedStyle(labels).zIndex, 10),
    };
  });
  expect(presentation.labelsZ).toBeGreaterThan(presentation.presentationZ);
}

test('Orbit Map forwards GraphView readiness while System Map stays dedicated', () => {
  for (const file of ['GalaxyView.tsx']) {
    const source = readFileSync(resolve(process.cwd(), 'src/renderer/modes', file), 'utf8');
    expect(source).toContain('readonly onReady?: (view: GraphView | null) => void;');
    expect(source).toMatch(/<SigmaGraphView[\s\S]*onReady=\{onReady\}/u);
    expect(source).toContain('readonly onCameraRatioChange?: (ratio: number) => void;');
    expect(source).toMatch(/<SigmaGraphView[\s\S]*onCameraRatioChange=\{(?:onCameraRatioChange|handleCameraRatioChange)\}/u);
  }

  const systemSource = readFileSync(resolve(process.cwd(), 'src/renderer/modes/BlueprintView.tsx'), 'utf8');
  expect(systemSource).toMatch(/<SystemMapDiagram[\s\S]*model=\{projection\.model\}[\s\S]*store=\{store\}/u);
  expect(systemSource).toContain('new SystemMapGraphView');
  expect(systemSource).not.toContain('<SigmaGraphView');
});

test('search results rematerialize when the snapshot search index changes', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
  const start = source.indexOf('const searchResults = useMemo');
  expect(start).toBeGreaterThan(-1);
  expect(source.slice(start, start + 500)).toContain(
    '[searchIndex, state.filters, state.query, state.structuralScope]',
  );
});

test('DOM browser and both product modes share one selection', async () => {
  const launched = await launchBuiltApp();
  try {
    await expandNodeBrowser(launched.page);
    await launched.page.getByRole('button', { name: /signal-platform repository/u }).click();
    const root = launched.page.getByTestId('github-memory-explorer');
    const selected = await root.getAttribute('data-selected-entity');
    expect(selected).toBeTruthy();

    for (const [shortcut, mode] of [['Control+2', 'blueprint'], ['Control+1', 'galaxy']] as const) {
      await launched.page.keyboard.press(shortcut);
      await expect(root).toHaveAttribute('data-mode', mode);
      await expect(root).toHaveAttribute('data-selected-entity', selected!);
      if (mode === 'blueprint') {
        await expect(launched.page.getByRole('region', { name: 'System Map structural view' }))
          .toBeVisible();
      } else {
        await expectEffectsPresentation(launched.page, mode);
      }
      await expect(launched.page.getByRole('complementary', { name: 'Inspector' }))
        .toContainText(/signal-platform/u);
    }
  } finally {
    await closeBuiltApp(launched);
  }
});

test('selecting the owner cannot surface a Sigma hover layer over the System Map core', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    await expandNodeBrowser(launched.page);
    await launched.page.getByRole('button', { name: 'fatalatra owner' }).click();
    const systemMap = launched.page.getByRole('region', { name: 'System Map structural view' });
    await expect(systemMap.locator('[data-system-map-diagram="true"]')).toBeVisible();
    await expect(systemMap.locator('.github-memory-graph, canvas')).toHaveCount(0);
    await expect(systemMap.getByRole('button', { name: /MEMORY CORE/iu }))
      .toHaveAttribute('aria-pressed', 'true');
  } finally {
    await closeBuiltApp(launched);
  }
});

test('Sigma selection remains non-color-only while effects stay presentation-only', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/graph/appearance-reducers.ts'), 'utf8');
  expect(source).toContain('size: attributes.size * 1.55');
  expect(source).toContain('highlighted: true');
  expect(source).toContain('size: Math.max(2.1, attributes.size * 1.8)');
});

test('global search temporarily reveals an entity without clearing structural scope', async () => {
  const launched = await launchBuiltApp();
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await launched.page.getByRole('button', { name: 'Scope repository glc-context' }).click();
    const scope = await root.getAttribute('data-structural-scope');
    expect(scope).toMatch(/^repository:/u);

    await launched.page.keyboard.press('Control+K');
    const palette = launched.page.getByRole('dialog', { name: 'Command palette' });
    const search = palette.getByRole('searchbox', { name: /Search memory/u });
    await search.fill('signal-platform');
    await palette.getByRole('button', {
      name: 'signal-platform, Repository',
      exact: true,
    }).click();
    const selected = await root.getAttribute('data-selected-entity');
    expect(selected).toMatch(/^repository:/u);
    await expect(root).toHaveAttribute('data-structural-scope', scope!);
    await expect(root).toHaveAttribute('data-temporary-reveal', selected!);
    await expect(launched.page.getByRole('img', { name: /temporarily revealing selected entity/u })).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});

test('an open populated palette drops entities removed by snapshot replacement', async () => {
  const userDataDirectory = await createE2eUserDataDirectory();
  const bundled = JSON.parse(
    await readFile(resolve(process.cwd(), 'resources/baseline-v2.json'), 'utf8'),
  ) as SnapshotV2;
  const current: SnapshotV2 = {
    ...bundled,
    entities: bundled.entities.map((entity) => entity.type === 'repository' && entity.label === 'signal-platform'
      ? { ...entity, label: 'e2e-stale-search' }
      : entity),
  };
  await seedE2eSnapshots(userDataDirectory, { current });
  try {
    const launched = await launchBuiltApp({ userDataDirectory, startupRefresh: false });
    try {
      await launched.page.keyboard.press('Control+K');
      const palette = launched.page.getByRole('dialog', { name: 'Command palette' });
      const search = palette.getByRole('searchbox', { name: /Search memory/u });
      await search.fill('e2e-stale-search');
      const staleRepository = palette.getByRole('button', {
        name: 'e2e-stale-search, Repository',
        exact: true,
      });
      await expect(staleRepository).toBeVisible();

      await launched.page.getByRole('button', { name: /Refresh snapshot/u }).evaluate((button) => button.click());
      await expect(launched.page.locator('[data-live-region="refresh"]')).toContainText('Refresh complete');
      await expect(search).toHaveValue('e2e-stale-search');
      await expect(staleRepository).toHaveCount(0);
    } finally {
      await closeBuiltApp(launched);
    }
  } finally {
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});
