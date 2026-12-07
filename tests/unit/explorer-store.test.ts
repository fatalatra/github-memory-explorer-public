import { getAvailableActions } from '../../src/renderer/app/actions';
import {
  createExplorerStore,
  createInitialExplorerState,
} from '../../src/renderer/app/explorer-store';
import type { Entity, ExplorerState } from '../../src/shared/contracts';
import { describe, expect, it, vi } from 'vitest';

function entity(
  id: string,
  type: Entity['type'],
  label: string,
  overrides: Partial<Entity> = {},
): Entity {
  return {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: 'source:00000000000000000000',
    ...overrides,
  };
}

function expectDeepFrozen(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const nested of Object.values(value)) expectDeepFrozen(nested, seen);
}

describe('initial explorer state', () => {
  it('uses the exact product defaults and accepts bootstrap reduced-motion input', () => {
    const state = createInitialExplorerState({ reducedMotion: true });

    expect(state).toEqual({
      mode: 'galaxy',
      savedPinIds: [],
      inspectorMode: 'follow',
      filters: { domains: [], repositories: [], types: [] },
      query: '',
      expandedRepositoryIds: [],
      focusDepth: 1,
      isPlaying: false,
      playbackRate: 1,
      panelWidths: { left: 248, right: 320 },
      collapsedPanels: { left: false, right: false },
      density: 'compact',
      effectsQuality: 'auto',
      reducedMotion: true,
      expertCommands: false,
    });
  });

  it('defaults effects quality to Auto and accepts only Auto or Ultra', () => {
    expect(createExplorerStore().getState().effectsQuality).toBe('auto');

    const store = createExplorerStore();
    store.setEffectsQuality('ultra');
    expect(store.getState().effectsQuality).toBe('ultra');
    expect(() => store.setEffectsQuality('balanced' as never)).toThrow(TypeError);
  });

  it('returns deeply immutable, serializable state without retaining override aliases', () => {
    const repositories = ['repository:a'];
    const state = createInitialExplorerState({
      filters: { repositories },
      savedPinIds: ['repository:a'],
    });

    repositories.push('repository:b');
    expect(state.filters.repositories).toEqual(['repository:a']);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.filters)).toBe(true);
    expect(Object.isFrozen(state.filters.repositories)).toBe(true);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});

describe('public state boundary invariants', () => {
  it('rejects non-finite panel widths without changing existing state', () => {
    expect(() => createInitialExplorerState({
      panelWidths: { left: Number.NaN },
    })).toThrow(/panelWidths\.left.*finite/i);

    const store = createExplorerStore();
    const before = store.getState();
    expect(() => store.setState({
      panelWidths: { right: Number.POSITIVE_INFINITY },
    })).toThrow(/panelWidths\.right.*finite/i);
    expect(store.getState()).toBe(before);
  });

  it.each([
    ['mode', () => createInitialExplorerState({ mode: 'orbit' as ExplorerState['mode'] })],
    ['inspector mode', () => createInitialExplorerState({
      inspectorMode: 'floating' as ExplorerState['inspectorMode'],
    })],
    ['density', () => createInitialExplorerState({
      density: 'spacious' as ExplorerState['density'],
    })],
    ['focus depth', () => createInitialExplorerState({
      focusDepth: 4 as ExplorerState['focusDepth'],
    })],
    ['playback rate', () => {
      const store = createExplorerStore();
      store.setState({ playbackRate: 3 as ExplorerState['playbackRate'] });
    }],
    ['palette scope', () => {
      const store = createExplorerStore();
      store.setState({ paletteScope: 'filtered' as never });
    }],
    ['filter type', () => {
      const store = createExplorerStore();
      store.setFilters({ types: ['branch' as Entity['type']] });
    }],
    ['structural scope kind', () => {
      const store = createExplorerStore();
      store.setStructuralScope({ kind: 'file' as never, id: 'file:a' });
    }],
  ])('rejects an unsupported runtime %s', (_name, operation) => {
    expect(operation).toThrow(TypeError);
  });

  it('rejects cyclic and non-string query values at initialization and update', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => createInitialExplorerState({
      query: cyclic as unknown as string,
    })).toThrow(/query.*string/i);

    const store = createExplorerStore();
    const before = store.getState();
    expect(() => store.setState({
      query: 42 as unknown as string,
    })).toThrow(/query.*string/i);
    expect(store.getState()).toBe(before);
  });

  it('forces a follow inspector to mirror selection during initialization and updates', () => {
    const store = createExplorerStore({
      selectedEntityId: 'file:selected',
      inspectorMode: 'follow',
      inspectorEntityId: 'file:contradictory',
    });
    expect(store.getState().inspectorEntityId).toBe('file:selected');

    store.setState({
      selectedEntityId: 'file:next',
      inspectorEntityId: 'file:still-contradictory',
    });
    expect(store.getState().inspectorEntityId).toBe('file:next');
  });

  it.each([
    ['without selection', undefined],
    ['with selection', 'file:selected'],
  ])('normalizes a pinned inspector without an entity to follow %s', (_name, selectedEntityId) => {
    const state = createInitialExplorerState({
      selectedEntityId,
      inspectorMode: 'pinned',
    });

    expect(state.inspectorMode).toBe('follow');
    expect(state.inspectorEntityId).toBe(selectedEntityId);
  });

  it('keeps normalized override and update snapshots JSON-safe and deeply frozen', () => {
    const pins = ['file:a'];
    const store = createExplorerStore({
      mode: 'blueprint',
      selectedEntityId: 'file:a',
      inspectorMode: 'follow',
      inspectorEntityId: 'file:contradictory',
      savedPinIds: pins,
      filters: {
        domains: ['domain:a'],
        repositories: ['repository:a'],
        types: ['file'],
        from: '2026-01-01T00:00:00Z',
        to: '2026-12-31T23:59:59Z',
      },
      structuralScope: { kind: 'repository', id: 'repository:a' },
      expandedRepositoryIds: ['repository:a'],
      panelWidths: { left: 264, right: 336 },
      collapsedPanels: { left: true, right: false },
      reducedMotion: true,
    });
    pins.push('file:caller-mutation');

    expect(store.getState().inspectorEntityId).toBe('file:a');
    expect(JSON.parse(JSON.stringify(store.getState()))).toEqual(store.getState());
    expectDeepFrozen(store.getState());

    const repositories = ['repository:b'];
    store.setState({
      selectedEntityId: 'file:b',
      inspectorEntityId: 'file:contradictory-again',
      filters: { repositories },
      panelWidths: { left: 280 },
    });
    repositories.push('repository:caller-mutation');

    expect(store.getState().inspectorEntityId).toBe('file:b');
    expect(store.getState().filters.repositories).toEqual(['repository:b']);
    expect(JSON.parse(JSON.stringify(store.getState()))).toEqual(store.getState());
    expectDeepFrozen(store.getState());
  });
});

describe('selection and inspector state', () => {
  it('keeps selection, saved pins, and inspector pin independent', () => {
    const store = createExplorerStore();
    store.select('repository:a');
    store.toggleSavedPin('repository:a');
    store.pinInspector('repository:a');
    store.select('repository:b');

    expect(store.getState().selectedEntityId).toBe('repository:b');
    expect(store.getState().savedPinIds).toEqual(['repository:a']);
    expect(store.getState().inspectorEntityId).toBe('repository:a');
    expect(store.getState().inspectorMode).toBe('pinned');
  });

  it('follows selection until pinned and resumes from the current selection', () => {
    const store = createExplorerStore();
    store.select('file:a');
    expect(store.getState().inspectorEntityId).toBe('file:a');

    store.pinInspector();
    store.select('file:b');
    expect(store.getState().inspectorEntityId).toBe('file:a');

    store.followInspector();
    expect(store.getState().inspectorMode).toBe('follow');
    expect(store.getState().inspectorEntityId).toBe('file:b');
  });

  it('publishes immutable snapshots through one observable store', () => {
    const store = createExplorerStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    const before = store.getState();

    store.select('repository:a');
    const after = store.getState();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(after).not.toBe(before);
    expect(before.selectedEntityId).toBeUndefined();
    expect(after.selectedEntityId).toBe('repository:a');
    expect(Object.isFrozen(after)).toBe(true);

    unsubscribe();
    store.select('repository:b');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('filters, reveal, and view commands', () => {
  it('temporarily reveals and clears an entity without mutating active filters', () => {
    const store = createExplorerStore();
    store.setFilters({ repositories: ['repository:a'] });
    const filteredState = store.getState();

    store.revealTemporarily('commit:b1');
    expect(store.getState().filters).toEqual(filteredState.filters);
    expect(store.getState().temporaryRevealEntityId).toBe('commit:b1');

    store.clearTemporaryReveal();
    expect(store.getState().filters).toEqual(filteredState.filters);
    expect(store.getState().temporaryRevealEntityId).toBeUndefined();
  });

  it('merges filter patches and keeps Blueprint expansion distinct', () => {
    const store = createExplorerStore();
    store.setFilters({ domains: ['domain:a'] });
    store.setFilters({ repositories: ['repository:a'] });
    store.expandRepository('repository:a');
    store.expandRepository('repository:a');
    store.toggleRepositoryExpanded('repository:b');
    store.collapseRepository('repository:a');

    expect(store.getState().filters).toEqual({
      domains: ['domain:a'],
      repositories: ['repository:a'],
      types: [],
    });
    expect(store.getState().expandedRepositoryIds).toEqual(['repository:b']);
  });

  it('implements product-mode, scope, focus, query, playback, and motion commands', () => {
    const store = createExplorerStore();
    store.setMode('blueprint');
    store.setStructuralScope({ kind: 'repository', id: 'repository:a' });
    store.setFocusDepth('all');
    store.setQuery('memory');
    store.setPlayhead('2026-07-01T00:00:00Z');
    store.setPlaying(true);
    store.setPlaybackRate(2);
    store.setReducedMotion(true);

    expect(store.getState()).toMatchObject({
      mode: 'blueprint',
      structuralScope: { kind: 'repository', id: 'repository:a' },
      focusDepth: 'all',
      query: 'memory',
      playhead: '2026-07-01T00:00:00Z',
      isPlaying: true,
      playbackRate: 2,
      reducedMotion: true,
    });

    store.togglePlayback();
    expect(store.getState().isPlaying).toBe(false);
  });
});

describe('navigation history', () => {
  it('keeps at most 50 distinct locations and restores only navigation fields', () => {
    const store = createExplorerStore();
    store.setFilters({ repositories: ['repository:kept'] });

    for (let index = 1; index <= 60; index += 1) {
      store.select(`repository:${index}`);
    }
    store.select('repository:60');

    const history = store.getNavigationHistory();
    expect(history).toHaveLength(50);
    expect(history[0]?.selectedEntityId).toBe('repository:11');
    expect(history.at(-1)?.selectedEntityId).toBe('repository:60');

    expect(store.goBack()).toBe(true);
    expect(store.getState().selectedEntityId).toBe('repository:59');
    expect(store.getState().filters.repositories).toEqual(['repository:kept']);
    expect(store.goForward()).toBe(true);
    expect(store.getState().selectedEntityId).toBe('repository:60');
  });
});

describe('loaded entity reconciliation', () => {
  it('unpins a missing inspector, preserves its saved pin, and returns frozen recovery data', () => {
    const store = createExplorerStore();
    store.select('file:selected');
    store.toggleSavedPin('file:missing');
    store.pinInspector('file:missing');

    const result = store.reconcileLoadedEntities(['file:selected']);

    expect(result).toEqual({
      status: 'inspector-unavailable',
      unavailableEntityId: 'file:missing',
      message: 'Entity unavailable in new snapshot',
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(store.getState().inspectorMode).toBe('follow');
    expect(store.getState().inspectorEntityId).toBe('file:selected');
    expect(store.getState().savedPinIds).toEqual(['file:missing']);
  });

  it('does not unpin an inspector that is loaded but outside active filters', () => {
    const store = createExplorerStore();
    store.select('file:selected');
    store.pinInspector('file:pinned');
    store.setFilters({ repositories: ['repository:other'] });
    const before = store.getState();

    const result = store.reconcileLoadedEntities(new Set(['file:selected', 'file:pinned']));

    expect(result).toEqual({ status: 'unchanged' });
    expect(Object.isFrozen(result)).toBe(true);
    expect(store.getState()).toBe(before);
    expect(store.getState().inspectorMode).toBe('pinned');
    expect(store.getState().inspectorEntityId).toBe('file:pinned');
  });
});

describe('escape handling', () => {
  it('does not treat a persistent inspector tab as a dismissible menu', () => {
    const store = createExplorerStore();
    store.setFocusDepth(2);
    store.openMenu('inspector-links');

    expect(store.escape()).toBe('focus');
    expect(store.getState().focusDepth).toBe(1);
    expect(store.getState().activeMenuId).toBe('inspector-links');
  });

  it('closes one transient layer in menu, palette, focus, reveal priority', () => {
    const store = createExplorerStore();
    store.revealTemporarily('file:a');
    store.setFocusDepth(3);
    store.openPalette('active');
    store.openMenu('entity:file:a');

    expect(store.escape()).toBe('menu');
    expect(store.getState().activeMenuId).toBeUndefined();
    expect(store.getState().paletteScope).toBe('active');

    expect(store.escape()).toBe('palette');
    expect(store.getState().paletteScope).toBeUndefined();
    expect(store.getState().focusDepth).toBe(3);

    expect(store.escape()).toBe('focus');
    expect(store.getState().focusDepth).toBe(1);
    expect(store.getState().temporaryRevealEntityId).toBe('file:a');

    expect(store.escape()).toBe('temporaryReveal');
    expect(store.getState().temporaryRevealEntityId).toBeUndefined();
    expect(store.escape()).toBeUndefined();
  });
});

describe('available actions', () => {
  const entities = [
    entity('owner:a', 'owner', 'fatalatra'),
    entity('domain:a', 'domain', 'Products'),
    entity('repository:a', 'repository', 'memory-explorer', {
      domainId: 'domain:a',
      url: 'https://github.com/fatalatra/memory-explorer',
    }),
    entity('file:a', 'file', 'explorer-store.ts', {
      domainId: 'domain:a',
      repositoryId: 'repository:a',
      path: 'src/explorer-store.ts',
      url: 'https://github.com/fatalatra/memory-explorer/blob/main/src/explorer-store.ts',
    }),
  ];

  it('omits entity commands that are invalid without a loaded selection', () => {
    const actions = getAvailableActions(createInitialExplorerState(), entities);
    const ids = actions.map((action) => action.id);

    expect(ids).toContain('overview');
    expect(ids).toContain('view-blueprint');
    expect(ids).not.toContain('view-galaxy');
    expect(ids).not.toContain('save-pin');
    expect(ids).not.toContain('focus');
    expect(ids).not.toContain('reveal-in-navigation');
    expect(actions.every((action) => !('disabled' in action))).toBe(true);
  });

  it('returns only valid selection and inspector commands', () => {
    const selected: ExplorerState = createInitialExplorerState({
      selectedEntityId: 'file:a',
      inspectorEntityId: 'file:a',
      savedPinIds: ['file:a'],
      inspectorMode: 'pinned',
    });
    const ids = getAvailableActions(selected, entities).map((action) => action.id);

    expect(ids).toContain('remove-pin');
    expect(ids).not.toContain('save-pin');
    expect(ids).toContain('follow-inspector');
    expect(ids).not.toContain('pin-inspector');
    expect(ids).toContain('focus');
    expect(ids).toContain('reveal-in-navigation');
    expect(ids).toContain('copy-path');
    expect(ids).toContain('open-github');
    expect(ids).not.toContain('copy-sha');
  });

  it('advertises Ctrl+Enter only for the action the keyboard actually runs', () => {
    const selected = createInitialExplorerState({ selectedEntityId: 'repository:a' });
    const actions = getAvailableActions(selected, entities);

    expect(actions.find((action) => action.id === 'save-pin')?.shortcut).toBeUndefined();
    expect(actions.find((action) => action.id === 'open-github')?.shortcut).toBe('Ctrl+Enter');
  });
});
