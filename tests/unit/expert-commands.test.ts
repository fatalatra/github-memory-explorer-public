import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, SettingsRepository } from '../../src/main/services/settings-repository';
import { getAvailableActions, isExpertAction } from '../../src/renderer/app/actions';
import { createExplorerStore, createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { CommandPalette } from '../../src/renderer/components/CommandPalette';
import { SettingsDialog } from '../../src/renderer/components/SettingsDialog';

const noop = () => undefined;
const REIMPORT_PATH = 'C:\\graphs\\graph.json';

const tempDirs: string[] = [];

async function tempRepository(): Promise<SettingsRepository> {
  const baseDirectory = await mkdtemp(path.join(tmpdir(), 'gme-expert-commands-'));
  tempDirs.push(baseDirectory);
  return new SettingsRepository({ baseDirectory });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('expert action filtering (pure logic)', () => {
  it('defaults the setting to off in state, defaults, and the persisted contract', () => {
    expect(createInitialExplorerState().expertCommands).toBe(false);
    expect(DEFAULT_SETTINGS.expertCommands).toBe(false);
  });

  it('marks exactly the advanced/system-noisy actions as expert-only', () => {
    for (const id of [
      'open-keyboard-reference',
      'reset-bundled',
      'reimport-graphify',
      'export-graph-repo',
    ] as const) {
      expect(isExpertAction(id)).toBe(true);
    }
    for (const id of [
      'overview',
      'open-global-search',
      'open-mode-search',
      'open-source-status',
      'open-settings',
      'import-graphify',
      'view-blueprint',
      'save-pin',
      'focus',
    ] as const) {
      expect(isExpertAction(id)).toBe(false);
    }
  });

  it('keeps only the quiet core list when expert commands are off', () => {
    const ids = getAvailableActions(createInitialExplorerState(), [], {
      graphifyReimportPath: REIMPORT_PATH,
      expertCommands: false,
    }).map((action) => action.id);

    expect(ids).toEqual([
      'overview',
      'open-global-search',
      'open-mode-search',
      'open-source-status',
      'open-settings',
      'import-graphify',
      'view-blueprint',
    ]);
  });

  it('always keeps Import Graphify visible, even in quiet mode with a re-import path', () => {
    const ids = getAvailableActions(createInitialExplorerState(), [], {
      graphifyReimportPath: REIMPORT_PATH,
      expertCommands: false,
    }).map((action) => action.id);

    expect(ids).toContain('import-graphify');
    expect(ids).not.toContain('reimport-graphify');
  });

  it('restores the full list when expert commands are on', () => {
    const ids = getAvailableActions(createInitialExplorerState(), [], {
      graphifyReimportPath: REIMPORT_PATH,
      expertCommands: true,
    }).map((action) => action.id);

    expect(ids).toEqual([
      'overview',
      'open-global-search',
      'open-mode-search',
      'open-keyboard-reference',
      'open-source-status',
      'open-settings',
      'reset-bundled',
      'import-graphify',
      'export-graph-repo',
      'reimport-graphify',
      'view-blueprint',
    ]);
  });

  it('keeps the legacy full list when the option is omitted (back-compat)', () => {
    const ids = getAvailableActions(createInitialExplorerState(), [], {
      graphifyReimportPath: REIMPORT_PATH,
    }).map((action) => action.id);

    expect(ids).toContain('export-graph-repo');
    expect(ids).toContain('reimport-graphify');
    expect(ids).toContain('open-keyboard-reference');
    expect(ids).toContain('reset-bundled');
  });
});

describe('expertCommands explorer store', () => {
  it('toggles through the store like sibling preferences', () => {
    const store = createExplorerStore();
    expect(store.getState().expertCommands).toBe(false);

    store.setExpertCommands(true);
    expect(store.getState().expertCommands).toBe(true);

    store.setExpertCommands(false);
    expect(store.getState().expertCommands).toBe(false);
  });

  it('rejects non-boolean values through state validation', () => {
    const store = createExplorerStore();
    expect(() => store.setState({ expertCommands: 'yes' as never })).toThrow(TypeError);
  });
});

describe('expertCommands persistence', () => {
  it('round-trips an enabled toggle through the settings repository', async () => {
    const repository = await tempRepository();
    await repository.save({ ...DEFAULT_SETTINGS, expertCommands: true });
    expect((await repository.load()).expertCommands).toBe(true);
  });

  it('migrates legacy settings files without the key to off', async () => {
    const repository = await tempRepository();
    const { expertCommands: _omitted, ...legacy } = DEFAULT_SETTINGS;
    await writeFile(repository.path, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');
    expect((await repository.load()).expertCommands).toBe(false);
  });

  it('sanitizes a non-boolean persisted value back to off', async () => {
    const repository = await tempRepository();
    await writeFile(
      repository.path,
      `${JSON.stringify({ ...DEFAULT_SETTINGS, expertCommands: 'yes' }, null, 2)}\n`,
      'utf8',
    );
    expect((await repository.load()).expertCommands).toBe(false);
  });
});

describe('command palette query gating', () => {
  const paletteProps = {
    open: true,
    scope: 'global' as const,
    query: 'path alpha -> beta',
    results: [],
    actions: [],
    queryPreview: { status: 'ready' as const, summary: 'Shortest path, up to 3 hops' },
    onQueryChange: noop,
    onSelectResult: noop,
    onAction: noop,
    onRunQuery: noop,
    onClose: noop,
  };

  it('hides the graph-query preview in quiet mode while the palette stays usable', () => {
    const markup = renderToStaticMarkup(
      createElement(CommandPalette, { ...paletteProps, expertCommands: false }),
    );

    expect(markup).not.toContain('Graph query');
    expect(markup).not.toContain('Run query');
    expect(markup).toContain('Search memory');
  });

  it('shows the graph-query preview when expert commands are on', () => {
    const markup = renderToStaticMarkup(
      createElement(CommandPalette, { ...paletteProps, expertCommands: true }),
    );

    expect(markup).toContain('Graph query');
    expect(markup).toContain('Run query');
    expect(markup).toContain('Shortest path, up to 3 hops');
  });
});

describe('settings dialog expert toggle', () => {
  const dialogProps = {
    open: true,
    owner: 'fatalatra',
    sourceLabel: 'Bundled snapshot',
    generatedAt: '2026-07-10T14:02:13.793Z',
    coverageLabel: 'Full coverage',
    density: 'compact' as const,
    effectsQuality: 'auto' as const,
    reducedMotion: false,
    systemReducedMotion: false,
    collapsedPanels: { left: false, right: false },
    onDensityChange: noop,
    onEffectsQualityChange: noop,
    onReducedMotionChange: noop,
    onPanelCollapsedChange: noop,
    onExpertCommandsChange: noop,
    onClose: noop,
  };

  it('renders the Expert commands toggle reflecting the setting', () => {
    const off = renderToStaticMarkup(
      createElement(SettingsDialog, { ...dialogProps, expertCommands: false }),
    );
    expect(off).toContain('Expert commands');
    expect(off).toContain('aria-label="Expert commands" aria-pressed="false"');

    const on = renderToStaticMarkup(
      createElement(SettingsDialog, { ...dialogProps, expertCommands: true }),
    );
    expect(on).toContain('aria-label="Expert commands" aria-pressed="true"');
  });
});
