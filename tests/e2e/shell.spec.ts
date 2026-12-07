import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  closeBuiltApp,
  launchBuiltApp,
  retryElectronEvaluate,
  type LaunchedApp,
} from './helpers';

interface LaunchedShell extends LaunchedApp {
  close(): Promise<void>;
}

async function launchShell(width: number, height: number): Promise<LaunchedShell> {
  const launched = await launchBuiltApp();
  await retryElectronEvaluate(() => launched.app.evaluate(({ BrowserWindow }, size) => {
    const [window] = BrowserWindow.getAllWindows();
    window.setContentSize(size.width, size.height);
  }, { width, height }));
  await launched.page.waitForFunction(
    ({ expectedWidth, expectedHeight }) => (
      Math.abs(document.documentElement.clientWidth - expectedWidth) <= 1
      && Math.abs(document.documentElement.clientHeight - expectedHeight) <= 2
    ),
    { expectedWidth: width, expectedHeight: height },
    { timeout: 3_000 },
  );
  return {
    ...launched,
    close: () => closeBuiltApp(launched),
  };
}

interface StaticFixtures {
  paletteSettings: string;
  paletteSavePin: string;
  paletteGlobal: string;
  paletteActive: string;
  command: string;
  zeroProgress: string;
  firstLoad: string;
  staleState: string;
  settings: string;
  titlebar: string;
  inspector: string;
}

let staticFixturesCache: StaticFixtures | undefined;

function renderStaticFixtures(): StaticFixtures {
  if (staticFixturesCache !== undefined) return staticFixturesCache;
  const source = String.raw`
    import { createElement } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { AppTitlebar } from './src/renderer/components/AppTitlebar.tsx';
    import { CommandBar } from './src/renderer/components/CommandBar.tsx';
    import { CommandPalette } from './src/renderer/components/CommandPalette.tsx';
    import { Inspector } from './src/renderer/components/Inspector.tsx';
    import { ProductState } from './src/renderer/components/ProductState.tsx';
    import { SettingsDialog } from './src/renderer/components/SettingsDialog.tsx';
    const noop = () => undefined;
    const repository = { id:'repository:00000000000000000001', type:'repository', label:'ai-sync', confidence:'confirmed', sourceRef:'source:00000000000000000001', domainId:'domain:00000000000000000001', timestamp:'2026-07-10T14:02:13.793Z' };
    const outsideRepository = { ...repository, id:'repository:00000000000000000002', label:'coachapp', sourceRef:'source:00000000000000000002' };
    const artifact = { id:'artifact:00000000000000000001', type:'artifact', label:'README.md', confidence:'confirmed', sourceRef:'source:00000000000000000003', repositoryId:repository.id, domainId:repository.domainId, timestamp:'2026-07-10T14:02:13.793Z' };
    const relationship = { id:'relationship:00000000000000000001', source:repository.id, target:artifact.id, type:'contains', confidence:'confirmed', sourceRef:'source:00000000000000000004' };
    const actions = [
      { id:'overview', label:'Overview', group:'go-to' },
      { id:'save-pin', label:'Save pin', group:'action', entityId:repository.id },
      { id:'open-settings', label:'Settings', group:'system' },
    ];
    const results = [
      { entity:repository, matchKind:'exact-label', matchedField:'label', score:0, scopeLabel:'Repository', outsideActiveFilters:false },
      { entity:outsideRepository, matchKind:'exact-label', matchedField:'label', score:0, scopeLabel:'Repository', outsideActiveFilters:true },
    ];
    const palette = (scope, query, resultItems = results) => renderToStaticMarkup(createElement(CommandPalette, { open:true, scope, query, results:resultItems, actions, onQueryChange:noop, onSelectResult:noop, onAction:noop, onClose:noop }));
    const output = {
      paletteSettings: palette('global', 'Settings', []),
      paletteSavePin: palette('global', 'save pin', []),
      paletteGlobal: palette('global', 'coachapp'),
      paletteActive: palette('active', 'coachapp'),
      command: renderToStaticMarkup(createElement(CommandBar, { mode:'galaxy', scopeLabel:'All memory', isFiltered:false, onOpenPalette:noop, onModeChange:noop, onOpenSourceStatus:noop })),
      zeroProgress: renderToStaticMarkup(createElement(ProductState, { kind:'refreshing', stage:'repositories', completed:0, total:0, onCancel:noop })),
      firstLoad: renderToStaticMarkup(createElement(ProductState, { kind:'first-load', generatedAt:'2026-07-10T14:02:13.793Z', coverageLabel:'Partial coverage' })),
      staleState: renderToStaticMarkup(createElement(ProductState, { kind:'stale', generatedAt:'2026-07-10T14:02:13.793Z', onRetry:noop })),
      settings: renderToStaticMarkup(createElement(SettingsDialog, { open:true, owner:'fatalatra', sourceLabel:'Bundled snapshot', generatedAt:'2026-07-10T14:02:13.793Z', coverageLabel:'Partial coverage', density:'compact', effectsQuality:'auto', reducedMotion:false, systemReducedMotion:false, collapsedPanels:{left:true,right:true}, onDensityChange:noop, onEffectsQualityChange:noop, onReducedMotionChange:noop, onPanelCollapsedChange:noop, onClose:noop })),
      titlebar: renderToStaticMarkup(createElement(AppTitlebar, { owner:'fatalatra', generatedAt:'2026-07-10T14:02:13.793Z', coverageLabel:'Partial coverage', onOpenSourceStatus:noop })),
      inspector: renderToStaticMarkup(createElement(Inspector, { entity:repository, links:[{relationship,entity:artifact,direction:'outbound'}], history:[artifact], activeTab:'details', saved:false, inspectorMode:'follow', collapsed:false, onTabChange:noop, onToggleSaved:noop, onToggleInspectorMode:noop, onSelectEntity:noop, onExpand:noop })),
    };
    process.stdout.write(JSON.stringify(output));
  `;
  const cli = resolve('node_modules/tsx/dist/cli.mjs');
  const output = execFileSync(process.execPath, [cli, '-e', source], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  staticFixturesCache = JSON.parse(output) as StaticFixtures;
  return staticFixturesCache;
}

test('static: queried palette searches actions and applies active scope only to entities', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.paletteSettings).toContain('aria-label="Settings"');
  expect(fixtures.paletteSettings).toContain('System');

  expect(fixtures.paletteSavePin).toContain('aria-label="Save pin"');

  expect(fixtures.paletteGlobal).toContain('aria-label="coachapp, Repository"');

  expect(fixtures.paletteActive).not.toContain('aria-label="coachapp, Repository"');
});

test('static: source CTA is honest and not primary', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.command).toContain('aria-label="Source status"');
  expect(fixtures.command).not.toContain('primary-action');
  expect(fixtures.command).not.toContain('aria-label="Refresh"');
});

test('static: zero-total refresh progress uses a status instead of an invalid range', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.zeroProgress).not.toContain('role="progressbar"');
  expect(fixtures.zeroProgress).toContain('role="status"');
});

test('static: collapsed panel controls expose their next action', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.settings).toContain('aria-label="Expand navigation panel"');
  expect(fixtures.settings).toContain('aria-label="Expand inspector panel"');
});

test('static: effects quality remains separate from the reduced-motion override', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.settings).toContain('aria-label="Automatic effects quality"');
  expect(fixtures.settings).toContain('aria-label="Ultra effects quality"');
  expect(fixtures.settings).toContain('aria-label="Reduce motion"');
  expect(fixtures.settings).toContain('accessibility override');
  expect(fixtures.settings).toContain('Reduced Motion overrides animated GPU effects');
});

test('static: titlebar dates use tabular numerals', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.titlebar).toMatch(/titlebar-status[^>]*tabular|tabular[^>]*titlebar-status/u);
});

test('static: product-state dates use tabular numerals', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.firstLoad).toContain('class="tabular"');
  expect(fixtures.staleState).toContain('class="tabular"');
});

test('static: inspector tabs control labelled panels with one roving tab stop', () => {
  const fixtures = renderStaticFixtures();
  expect(fixtures.inspector).toContain('aria-controls="inspector-panel-details"');
  expect(fixtures.inspector).toContain('id="inspector-panel-details"');
  expect(fixtures.inspector).toContain('tabindex="0"');
});

test('static: in-app reduced motion selector covers the common app root', () => {
  const motionCss = readFileSync('src/renderer/styles/motion.css', 'utf8');
  expect(motionCss).toContain('.app-root[data-reduced-motion="true"]');
});

test('renders one hero shell with real controls and no card grid at 1440x900', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    await expect(page.getByRole('banner')).toContainText('GitHub Memory');
    await expect(page.getByRole('button', { name: 'Search or command' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Memory navigation' })).toBeVisible();
    await expect(page.getByRole('main', { name: 'Atlas workspace' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Command bar' })
      .getByRole('button', { name: 'Source status' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Orbit Map' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'System Map' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Chronicle' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Current scope' })).toContainText('All memory');
    await expect(page.getByRole('status', { name: 'Snapshot status' })).toContainText('Current local snapshot');
    await expect(page.locator('[data-equal-metric-grid]')).toHaveCount(0);

    const search = page.getByRole('button', { name: 'Search or command' });
    await search.focus();
    await expect(search).toBeFocused();
    await expect(search).toHaveCSS('outline-style', 'solid');
    await expect(search).toHaveCSS('outline-color', 'rgb(255, 106, 44)');

    const remoteResources = await page.evaluate(() => performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((url) => /^https?:\/\//u.test(url)));
    expect(remoteResources).toEqual([]);
  } finally {
    await close();
  }
});

test('keeps floating graph utilities legible without internal horizontal overflow', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    const snapshotControls = page.getByRole('group', { name: 'Snapshot controls' });
    await expect(snapshotControls).toBeVisible();
    expect(await snapshotControls.evaluate((element) => Array.from(element.children)
      .every((child) => child.scrollWidth <= child.clientWidth))).toBe(true);

    const nodeBrowser = page.locator('[data-node-browser]');
    await expect(nodeBrowser).toBeVisible();
    await expect(nodeBrowser).not.toHaveAttribute('open', '');
    await nodeBrowser.locator('summary').click();
    await expect(nodeBrowser).toHaveAttribute('open', '');
    expect(await nodeBrowser.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(nodeBrowser).toHaveCSS('background-color', 'rgb(21, 24, 29)');
    expect(await nodeBrowser.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
  } finally {
    await close();
  }
});

test('switches views without losing the active structural scope', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    await page.getByRole('button', { name: 'Scope repository ai-sync' }).click();
    const scope = page.getByRole('region', { name: 'Current scope' });
    await expect(scope).toContainText('ai-sync');

    await page.getByRole('button', { name: 'System Map' }).click();
    await expect(page.getByRole('button', { name: 'System Map' })).toHaveAttribute('aria-pressed', 'true');
    await expect(scope).toContainText('ai-sync');

  } finally {
    await close();
  }
});

test('searches entities and available commands with honest global and active scopes', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    await page.getByRole('button', { name: 'Search or command' }).click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await expect(palette).toContainText('All indexed memory');
    await expect(palette.getByRole('button', { name: 'Overview' })).toBeVisible();

    const query = palette.getByRole('searchbox', { name: 'Search memory' });
    await query.fill('open-settings');
    await expect(palette.getByRole('button', { name: 'Settings' })).toBeVisible();

    await query.fill('ai-sync');
    await palette.getByRole('button', { name: /ai-sync/i }).first().click();
    await page.getByRole('button', { name: 'Search or command' }).click();
    await page.getByRole('searchbox', { name: 'Search memory' }).fill('Save pin');
    await expect(page.getByRole('dialog', { name: 'Command palette' })
      .getByRole('button', { name: 'Save pin' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Command palette' }))
      .not.toContainText('Ctrl+Enter');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Scope repository ai-sync' }).click();
    await page.keyboard.press('Control+k');
    const globalPalette = page.getByRole('dialog', { name: 'Command palette' });
    await globalPalette.getByRole('searchbox', { name: 'Search memory' }).fill('coachapp');
    await expect(globalPalette.getByRole('button', {
      name: 'coachapp, Repository',
      exact: true,
    })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+f');
    const activePalette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(activePalette).toContainText('Current view and filters');
    await activePalette.getByRole('searchbox', { name: 'Search memory' }).fill('coachapp');
    await expect(activePalette.getByRole('button', { name: /coachapp/i })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Comfortable density' }).click();
    await expect(settings.getByRole('button', { name: 'Comfortable density' }))
      .toHaveAttribute('aria-pressed', 'true');
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await expect(settings).toBeHidden();
  } finally {
    await close();
  }
});

test('traps and restores modal focus and supports palette keyboard selection', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    const opener = page.getByRole('button', { name: 'Search or command' });
    await opener.focus();
    await opener.click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const query = palette.getByRole('searchbox', { name: 'Search memory' });
    await expect(query).toBeFocused();
    await query.fill('open-settings');
    await page.keyboard.press('ArrowDown');
    await expect(palette.getByRole('button', { name: 'Settings' })).toBeFocused();
    await page.keyboard.press('Enter');

    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Close settings' })).toBeFocused();
    await settings.getByRole('button', { name: 'Close settings' }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(settings.getByRole('button', { name: /inspector panel/i })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();

    const settingsOpener = page.getByRole('button', { name: 'Settings' });
    await settingsOpener.focus();
    await settingsOpener.click();
    await page.keyboard.press('Escape');
    await expect(settingsOpener).toBeFocused();

    const shortcutOpener = page.getByRole('button', { name: 'Keyboard shortcuts' });
    await shortcutOpener.focus();
    await shortcutOpener.click();
    await expect(page.getByRole('button', { name: 'Close keyboard reference' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(shortcutOpener).toBeFocused();
  } finally {
    await close();
  }
});

test('supports inspector tab roving, navigation history, focus, and reduced motion', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    await page.getByRole('button', { name: 'Scope repository ai-sync' }).click();
    await page.getByRole('button', { name: 'System Map' }).click();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.getByRole('button', { name: 'Orbit Map' })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page.getByRole('button', { name: 'System Map' })).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('Control+k');
    await page.getByRole('searchbox', { name: 'Search memory' }).fill('ai-sync');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    const details = page.getByRole('tab', { name: 'Details' });
    const links = page.getByRole('tab', { name: 'Links' });
    await expect(details).toHaveAttribute('aria-controls', 'inspector-panel-details');
    await details.focus();
    await page.keyboard.press('ArrowRight');
    await expect(links).toBeFocused();
    await expect(links).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Links' })).toBeVisible();

    await page.keyboard.press('f');
    await expect(page.locator('.app-root')).toHaveAttribute('data-focus-depth', '2');
    await page.keyboard.press('Escape');
    await expect(page.locator('.app-root')).toHaveAttribute('data-focus-depth', '1');

    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Reduce motion' }).click();
    await expect(page.locator('.app-root')).toHaveAttribute('data-reduced-motion', 'true');
    const animationDurationMs = await settings.evaluate((element) => {
      const value = getComputedStyle(element).animationDuration;
      return Number.parseFloat(value) * (value.endsWith('ms') ? 1 : 1_000);
    });
    expect(animationDurationMs).toBeLessThanOrEqual(0.01);
    await settings.getByRole('button', { name: 'Collapse navigation panel' }).click();
    await expect(settings.getByRole('button', { name: 'Expand navigation panel' })).toBeVisible();
  } finally {
    await close();
  }
});

test('keeps OS reduced motion effective without overwriting the saved effects preference', async () => {
  const { close, page } = await launchShell(1440, 900);
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const root = page.getByTestId('github-memory-explorer');
    await expect(root).toHaveAttribute('data-reduced-motion', 'true');
    await expect(root).toHaveAttribute('data-reduced-motion-source', 'os');

    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings.getByRole('button', { name: 'Reduce motion' }))
      .toHaveAttribute('aria-pressed', 'false');
    await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
    await expect(root).toHaveAttribute('data-effects-preference', 'ultra');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(root).toHaveAttribute('data-reduced-motion', 'false');
    await expect(root).toHaveAttribute('data-reduced-motion-source', 'none');
    await expect(settings.getByRole('button', { name: 'Ultra effects quality' }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect(settings.getByRole('button', { name: 'Reduce motion' }))
      .toHaveAttribute('aria-pressed', 'false');
  } finally {
    await close();
  }
});

test('collapses one rail and never creates horizontal page scroll at 1024x680', async () => {
  const { close, page } = await launchShell(1024, 680);
  try {
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      clientHeight: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }));
    expect(Math.abs(dimensions.clientWidth - 1024)).toBeLessThanOrEqual(1);
    expect(Math.abs(dimensions.clientHeight - 680)).toBeLessThanOrEqual(2);
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
    expect(dimensions.bodyScrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);

    const navBounds = await page
      .getByRole('navigation', { name: 'Memory navigation' })
      .boundingBox();
    expect(navBounds?.width).toBeLessThanOrEqual(56);
    await expect(page.getByRole('button', { name: 'Search or command' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Command bar' })
      .getByRole('button', { name: 'Source status' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Orbit Map' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'System Map' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Chronicle' })).toHaveCount(0);

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    await expect(page.locator('[data-equal-metric-grid]')).toHaveCount(0);
  } finally {
    await close();
  }
});
