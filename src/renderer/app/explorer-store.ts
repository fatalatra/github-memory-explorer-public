import type {
  EffectsQualityPreference,
  EntityType,
  ExplorerState,
  ProductLayoutName,
} from '../../shared/contracts';

export type FocusDepth = ExplorerState['focusDepth'];
export type ExplorerFilters = ExplorerState['filters'];
export type StructuralScope = NonNullable<ExplorerState['structuralScope']>;
export type PaletteScope = 'global' | 'active';
export type EscapeResult = 'menu' | 'palette' | 'focus' | 'temporaryReveal';

export interface UnchangedEntityReconciliation {
  readonly status: 'unchanged';
}

export interface InspectorUnavailableReconciliation {
  readonly status: 'inspector-unavailable';
  readonly unavailableEntityId: string;
  readonly message: 'Entity unavailable in new snapshot';
}

export type LoadedEntityReconciliation =
  | UnchangedEntityReconciliation
  | InspectorUnavailableReconciliation;

export interface ExplorerStoreState extends ExplorerState {
  activeMenuId?: string;
  paletteScope?: PaletteScope;
}

export interface NavigationLocation {
  readonly mode: ProductLayoutName;
  readonly selectedEntityId?: string;
  readonly structuralScope?: StructuralScope;
  readonly focusDepth: FocusDepth;
  readonly playhead?: string;
}

type NestedStateOverrides = {
  filters?: {
    domains?: readonly string[];
    repositories?: readonly string[];
    types?: readonly EntityType[];
    from?: string;
    to?: string;
  };
  panelWidths?: Partial<ExplorerState['panelWidths']>;
  collapsedPanels?: Partial<ExplorerState['collapsedPanels']>;
};

export type ExplorerStateOverrides = Omit<
  Partial<ExplorerStoreState>,
  keyof NestedStateOverrides | 'savedPinIds' | 'expandedRepositoryIds'
> & NestedStateOverrides & {
  savedPinIds?: readonly string[];
  expandedRepositoryIds?: readonly string[];
};

export type ExplorerStateUpdate = ExplorerStateOverrides
  | ((state: Readonly<ExplorerStoreState>) => ExplorerStateOverrides);

export type ExplorerStoreListener = () => void;

type FreezableExplorerStoreState = Omit<
  ExplorerStoreState,
  'savedPinIds' | 'expandedRepositoryIds'
> & {
  savedPinIds: readonly string[];
  expandedRepositoryIds: readonly string[];
};

const HISTORY_LIMIT = 50;
const LAYOUT_NAMES: readonly ProductLayoutName[] = ['galaxy', 'blueprint'];
const ENTITY_TYPES: readonly EntityType[] = [
  'owner', 'domain', 'repository', 'module', 'artifact', 'file',
  'commit', 'issue', 'pullRequest', 'activityBucket',
];
const INSPECTOR_MODES: readonly ExplorerState['inspectorMode'][] = ['follow', 'pinned'];
const FOCUS_DEPTHS: readonly FocusDepth[] = [1, 2, 3, 'all'];
const PLAYBACK_RATES: readonly ExplorerState['playbackRate'][] = [1, 2];
const DENSITIES: readonly ExplorerState['density'][] = ['compact', 'comfortable'];
const EFFECTS_QUALITY_PREFERENCES: readonly EffectsQualityPreference[] = ['auto', 'ultra'];
const STRUCTURAL_SCOPE_KINDS: readonly StructuralScope['kind'][] = [
  'owner', 'domain', 'repository',
];
const PALETTE_SCOPES: readonly PaletteScope[] = ['global', 'active'];
const UNCHANGED_RECONCILIATION: UnchangedEntityReconciliation = Object.freeze({
  status: 'unchanged',
});

const DEFAULT_FILTERS: ExplorerFilters = {
  domains: [],
  repositories: [],
  types: [],
};

const DEFAULT_STATE: ExplorerState = {
  mode: 'galaxy',
  savedPinIds: [],
  inspectorMode: 'follow',
  filters: DEFAULT_FILTERS,
  query: '',
  expandedRepositoryIds: [],
  focusDepth: 1,
  isPlaying: false,
  playbackRate: 1,
  panelWidths: { left: 248, right: 320 },
  collapsedPanels: { left: false, right: false },
  density: 'compact',
  effectsQuality: 'auto',
  reducedMotion: false,
  expertCommands: false,
};

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function cloneScope(scope: StructuralScope | undefined): StructuralScope | undefined {
  return scope === undefined ? undefined : { kind: scope.kind, id: scope.id };
}

function freezeArray<T>(values: readonly T[]): readonly T[] {
  return Object.freeze([...values]);
}

function assertRecord(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }
}

function assertAllowed<T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): asserts value is T {
  if (!allowed.includes(value as T)) throw new TypeError(`${path} is unsupported`);
}

function assertBoolean(value: unknown, path: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${path} must be a boolean`);
}

function assertString(
  value: unknown,
  path: string,
  allowEmpty = false,
): asserts value is string {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    throw new TypeError(`${path} must be ${allowEmpty ? 'a string' : 'a non-empty string'}`);
  }
}

function assertOptionalString(value: unknown, path: string): asserts value is string | undefined {
  if (value !== undefined) assertString(value, path);
}

function assertStringArray(value: unknown, path: string): asserts value is readonly string[] {
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array`);
  for (const [index, item] of value.entries()) assertString(item, `${path}[${index}]`);
}

function assertFinitePanelWidth(value: unknown, path: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${path} must be a finite positive number`);
  }
}

function validateStateInput(value: FreezableExplorerStoreState): void {
  assertAllowed(value.mode, LAYOUT_NAMES, 'mode');
  assertOptionalString(value.selectedEntityId, 'selectedEntityId');
  assertOptionalString(value.hoveredEntityId, 'hoveredEntityId');
  assertStringArray(value.savedPinIds, 'savedPinIds');
  assertAllowed(value.inspectorMode, INSPECTOR_MODES, 'inspectorMode');
  assertOptionalString(value.inspectorEntityId, 'inspectorEntityId');

  assertRecord(value.filters, 'filters');
  assertStringArray(value.filters.domains, 'filters.domains');
  assertStringArray(value.filters.repositories, 'filters.repositories');
  if (!Array.isArray(value.filters.types)) throw new TypeError('filters.types must be an array');
  for (const [index, type] of value.filters.types.entries()) {
    assertAllowed(type, ENTITY_TYPES, `filters.types[${index}]`);
  }
  assertOptionalString(value.filters.from, 'filters.from');
  assertOptionalString(value.filters.to, 'filters.to');

  if (value.structuralScope !== undefined) {
    assertRecord(value.structuralScope, 'structuralScope');
    assertAllowed(value.structuralScope.kind, STRUCTURAL_SCOPE_KINDS, 'structuralScope.kind');
    assertString(value.structuralScope.id, 'structuralScope.id');
  }
  assertString(value.query, 'query', true);
  assertOptionalString(value.temporaryRevealEntityId, 'temporaryRevealEntityId');
  assertStringArray(value.expandedRepositoryIds, 'expandedRepositoryIds');
  assertAllowed(value.focusDepth, FOCUS_DEPTHS, 'focusDepth');
  assertOptionalString(value.playhead, 'playhead');
  assertBoolean(value.isPlaying, 'isPlaying');
  assertAllowed(value.playbackRate, PLAYBACK_RATES, 'playbackRate');

  assertRecord(value.panelWidths, 'panelWidths');
  assertFinitePanelWidth(value.panelWidths.left, 'panelWidths.left');
  assertFinitePanelWidth(value.panelWidths.right, 'panelWidths.right');
  assertRecord(value.collapsedPanels, 'collapsedPanels');
  assertBoolean(value.collapsedPanels.left, 'collapsedPanels.left');
  assertBoolean(value.collapsedPanels.right, 'collapsedPanels.right');
  assertAllowed(value.density, DENSITIES, 'density');
  assertAllowed(value.effectsQuality, EFFECTS_QUALITY_PREFERENCES, 'effectsQuality');
  assertBoolean(value.reducedMotion, 'reducedMotion');
  assertBoolean(value.expertCommands, 'expertCommands');
  assertOptionalString(value.activeMenuId, 'activeMenuId');
  if (value.paletteScope !== undefined) {
    assertAllowed(value.paletteScope, PALETTE_SCOPES, 'paletteScope');
  }
}

function createFrozenState(value: FreezableExplorerStoreState): ExplorerStoreState {
  validateStateInput(value);
  let inspectorMode = value.inspectorMode;
  let inspectorEntityId = value.inspectorEntityId;
  if (inspectorMode === 'follow') {
    inspectorEntityId = value.selectedEntityId;
  } else if (inspectorEntityId === undefined) {
    inspectorMode = 'follow';
    inspectorEntityId = value.selectedEntityId;
  }

  const filters: ExplorerFilters = {
    domains: freezeArray(unique(value.filters.domains)) as string[],
    repositories: freezeArray(unique(value.filters.repositories)) as string[],
    types: freezeArray([...new Set(value.filters.types)]) as EntityType[],
  };
  if (value.filters.from !== undefined) filters.from = value.filters.from;
  if (value.filters.to !== undefined) filters.to = value.filters.to;
  Object.freeze(filters);

  const state: ExplorerStoreState = {
    mode: value.mode,
    savedPinIds: freezeArray(unique(value.savedPinIds)) as string[],
    inspectorMode,
    filters,
    query: value.query,
    expandedRepositoryIds: freezeArray(unique(value.expandedRepositoryIds)) as string[],
    focusDepth: value.focusDepth,
    isPlaying: value.isPlaying,
    playbackRate: value.playbackRate,
    panelWidths: Object.freeze({ ...value.panelWidths }),
    collapsedPanels: Object.freeze({ ...value.collapsedPanels }),
    density: value.density,
    effectsQuality: value.effectsQuality,
    reducedMotion: value.reducedMotion,
    expertCommands: value.expertCommands,
  };

  if (value.selectedEntityId !== undefined) state.selectedEntityId = value.selectedEntityId;
  if (value.hoveredEntityId !== undefined) state.hoveredEntityId = value.hoveredEntityId;
  if (inspectorEntityId !== undefined) state.inspectorEntityId = inspectorEntityId;
  if (value.structuralScope !== undefined) {
    state.structuralScope = Object.freeze(cloneScope(value.structuralScope) as StructuralScope);
  }
  if (value.temporaryRevealEntityId !== undefined) {
    state.temporaryRevealEntityId = value.temporaryRevealEntityId;
  }
  if (value.playhead !== undefined) state.playhead = value.playhead;
  if (value.activeMenuId !== undefined) state.activeMenuId = value.activeMenuId;
  if (value.paletteScope !== undefined) state.paletteScope = value.paletteScope;

  return Object.freeze(state);
}

function mergeState(
  current: ExplorerStoreState,
  overrides: ExplorerStateOverrides,
): ExplorerStoreState {
  const filters = overrides.filters === undefined
    ? current.filters
    : { ...current.filters, ...overrides.filters };
  const panelWidths = overrides.panelWidths === undefined
    ? current.panelWidths
    : { ...current.panelWidths, ...overrides.panelWidths };
  const collapsedPanels = overrides.collapsedPanels === undefined
    ? current.collapsedPanels
    : { ...current.collapsedPanels, ...overrides.collapsedPanels };

  return createFrozenState({
    ...current,
    ...overrides,
    filters: filters as ExplorerFilters,
    panelWidths,
    collapsedPanels,
  });
}

function stateKey(state: ExplorerStoreState): string {
  return JSON.stringify(state);
}

function locationFromState(state: ExplorerStoreState): NavigationLocation {
  const location: {
    mode: ProductLayoutName;
    selectedEntityId?: string;
    structuralScope?: StructuralScope;
    focusDepth: FocusDepth;
    playhead?: string;
  } = {
    mode: state.mode,
    focusDepth: state.focusDepth,
  };
  if (state.selectedEntityId !== undefined) location.selectedEntityId = state.selectedEntityId;
  if (state.structuralScope !== undefined) {
    location.structuralScope = Object.freeze(cloneScope(state.structuralScope) as StructuralScope);
  }
  if (state.playhead !== undefined) location.playhead = state.playhead;
  return Object.freeze(location);
}

function locationKey(location: NavigationLocation): string {
  return JSON.stringify(location);
}

export function createInitialExplorerState(
  overrides: ExplorerStateOverrides = {},
): ExplorerStoreState {
  const selectedEntityId = overrides.selectedEntityId;
  const inspectorMode = overrides.inspectorMode ?? DEFAULT_STATE.inspectorMode;
  const inspectorEntityId = overrides.inspectorEntityId
    ?? (inspectorMode === 'follow' ? selectedEntityId : undefined);

  const initial = mergeState(createFrozenState(DEFAULT_STATE), {
    ...overrides,
    inspectorMode,
    inspectorEntityId,
  });
  return initial;
}

export class ExplorerStore {
  private state: ExplorerStoreState;
  private readonly listeners = new Set<ExplorerStoreListener>();
  private history: readonly NavigationLocation[];
  private historyCursor = 0;

  constructor(initial: ExplorerStateOverrides | ExplorerStoreState = {}) {
    this.state = createInitialExplorerState(initial);
    this.history = Object.freeze([locationFromState(this.state)]);
  }

  getState = (): ExplorerStoreState => this.state;

  subscribe = (listener: ExplorerStoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setState(update: ExplorerStateUpdate): void {
    this.applyState(update, true);
  }

  private applyState(update: ExplorerStateUpdate, recordHistory: boolean): void {
    const overrides = typeof update === 'function' ? update(this.state) : update;
    const next = mergeState(this.state, overrides);
    if (stateKey(next) === stateKey(this.state)) return;

    const previousLocation = locationFromState(this.state);
    const nextLocation = locationFromState(next);
    this.state = next;

    if (recordHistory && locationKey(previousLocation) !== locationKey(nextLocation)) {
      this.recordNavigationLocation(nextLocation);
    }
    for (const listener of [...this.listeners]) listener();
  }

  private recordNavigationLocation(location: NavigationLocation): void {
    const activeHistory = [...this.history.slice(0, this.historyCursor + 1)];
    const duplicateIndex = activeHistory.findIndex(
      (candidate) => locationKey(candidate) === locationKey(location),
    );
    if (duplicateIndex >= 0) activeHistory.splice(duplicateIndex, 1);
    activeHistory.push(location);
    if (activeHistory.length > HISTORY_LIMIT) {
      activeHistory.splice(0, activeHistory.length - HISTORY_LIMIT);
    }
    this.history = Object.freeze(activeHistory);
    this.historyCursor = activeHistory.length - 1;
  }

  getNavigationHistory(): readonly NavigationLocation[] {
    return this.history;
  }

  getNavigationCursor(): number {
    return this.historyCursor;
  }

  canGoBack(): boolean {
    return this.historyCursor > 0;
  }

  canGoForward(): boolean {
    return this.historyCursor < this.history.length - 1;
  }

  goBack(): boolean {
    if (!this.canGoBack()) return false;
    this.historyCursor -= 1;
    this.restoreLocation(this.history[this.historyCursor]);
    return true;
  }

  goForward(): boolean {
    if (!this.canGoForward()) return false;
    this.historyCursor += 1;
    this.restoreLocation(this.history[this.historyCursor]);
    return true;
  }

  private restoreLocation(location: NavigationLocation): void {
    this.applyState({
      mode: location.mode,
      selectedEntityId: location.selectedEntityId,
      structuralScope: cloneScope(location.structuralScope),
      focusDepth: location.focusDepth,
      playhead: location.playhead,
      inspectorEntityId: this.state.inspectorMode === 'follow'
        ? location.selectedEntityId
        : this.state.inspectorEntityId,
    }, false);
  }

  select(entityId?: string): void {
    this.setState({
      selectedEntityId: entityId,
      inspectorEntityId: this.state.inspectorMode === 'follow'
        ? entityId
        : this.state.inspectorEntityId,
    });
  }

  hover(entityId?: string): void {
    this.setState({ hoveredEntityId: entityId });
  }

  setMode(mode: ProductLayoutName): void {
    this.setState({ mode });
  }

  setStructuralScope(structuralScope?: StructuralScope): void {
    this.setState({ structuralScope: cloneScope(structuralScope) });
  }

  showOverview(ownerEntityId: string): void {
    this.setState({
      mode: 'galaxy',
      selectedEntityId: ownerEntityId,
      inspectorEntityId: this.state.inspectorMode === 'follow'
        ? ownerEntityId
        : this.state.inspectorEntityId,
      structuralScope: undefined,
      focusDepth: 1,
    });
  }

  toggleSavedPin(entityId: string): void {
    const savedPinIds = this.state.savedPinIds.includes(entityId)
      ? this.state.savedPinIds.filter((candidate) => candidate !== entityId)
      : [...this.state.savedPinIds, entityId];
    this.setState({ savedPinIds });
  }

  setSavedPins(savedPinIds: readonly string[]): void {
    this.setState({ savedPinIds });
  }

  pinInspector(entityId = this.state.inspectorEntityId ?? this.state.selectedEntityId): void {
    if (entityId === undefined) return;
    this.setState({ inspectorMode: 'pinned', inspectorEntityId: entityId });
  }

  followInspector(): void {
    this.setState({
      inspectorMode: 'follow',
      inspectorEntityId: this.state.selectedEntityId,
    });
  }

  reconcileLoadedEntities(loadedIds: Iterable<string>): LoadedEntityReconciliation {
    if (typeof loadedIds === 'string'
      || loadedIds === null
      || typeof (loadedIds as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function') {
      throw new TypeError('loadedIds must be an iterable of entity ID strings');
    }
    const loaded = new Set<string>();
    let index = 0;
    for (const entityId of loadedIds) {
      assertString(entityId, `loadedIds[${index}]`);
      loaded.add(entityId);
      index += 1;
    }

    const unavailableEntityId = this.state.inspectorMode === 'pinned'
      ? this.state.inspectorEntityId
      : undefined;
    if (unavailableEntityId === undefined || loaded.has(unavailableEntityId)) {
      return UNCHANGED_RECONCILIATION;
    }

    this.setState({
      inspectorMode: 'follow',
      inspectorEntityId: this.state.selectedEntityId,
    });
    return Object.freeze({
      status: 'inspector-unavailable',
      unavailableEntityId,
      message: 'Entity unavailable in new snapshot',
    });
  }

  setFilters(filters: ExplorerStateOverrides['filters']): void {
    if (filters === undefined) return;
    this.setState({ filters });
  }

  clearFilters(): void {
    this.setState({ filters: { domains: [], repositories: [], types: [], from: undefined, to: undefined } });
  }

  setQuery(query: string): void {
    this.setState({ query });
  }

  revealTemporarily(entityId: string): void {
    this.setState({ temporaryRevealEntityId: entityId });
  }

  clearTemporaryReveal(): void {
    this.setState({ temporaryRevealEntityId: undefined });
  }

  setExpandedRepositories(expandedRepositoryIds: readonly string[]): void {
    this.setState({ expandedRepositoryIds });
  }

  expandRepository(repositoryId: string): void {
    if (this.state.expandedRepositoryIds.includes(repositoryId)) return;
    this.setState({ expandedRepositoryIds: [...this.state.expandedRepositoryIds, repositoryId] });
  }

  collapseRepository(repositoryId: string): void {
    this.setState({
      expandedRepositoryIds: this.state.expandedRepositoryIds.filter(
        (candidate) => candidate !== repositoryId,
      ),
    });
  }

  toggleRepositoryExpanded(repositoryId: string): void {
    if (this.state.expandedRepositoryIds.includes(repositoryId)) {
      this.collapseRepository(repositoryId);
    } else {
      this.expandRepository(repositoryId);
    }
  }

  setFocusDepth(focusDepth: FocusDepth): void {
    this.setState({ focusDepth });
  }

  showAll(): void {
    this.setFocusDepth(1);
  }

  setPlayhead(playhead?: string): void {
    this.setState({ playhead });
  }

  setPlaying(isPlaying: boolean): void {
    this.setState({ isPlaying });
  }

  togglePlayback(): void {
    this.setPlaying(!this.state.isPlaying);
  }

  setPlaybackRate(playbackRate: ExplorerState['playbackRate']): void {
    this.setState({ playbackRate });
  }

  returnToNow(now: string): void {
    this.setState({ playhead: now, isPlaying: false });
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.setState({ reducedMotion });
  }

  setExpertCommands(expertCommands: boolean): void {
    this.setState({ expertCommands });
  }

  setEffectsQuality(preference: EffectsQualityPreference): void {
    if (!EFFECTS_QUALITY_PREFERENCES.includes(preference)) {
      throw new TypeError('effects quality preference is invalid');
    }
    this.setState({ effectsQuality: preference });
  }

  setPanelWidth(panel: keyof ExplorerState['panelWidths'], width: number): void {
    this.setState({ panelWidths: { [panel]: width } });
  }

  setPanelCollapsed(panel: keyof ExplorerState['collapsedPanels'], collapsed: boolean): void {
    this.setState({ collapsedPanels: { [panel]: collapsed } });
  }

  setDensity(density: ExplorerState['density']): void {
    this.setState({ density });
  }

  openMenu(menuId: string): void {
    this.setState({ activeMenuId: menuId });
  }

  closeMenu(): void {
    this.setState({ activeMenuId: undefined });
  }

  openPalette(scope: PaletteScope = 'global'): void {
    this.setState({ paletteScope: scope });
  }

  closePalette(): void {
    this.setState({ paletteScope: undefined });
  }

  escape(): EscapeResult | undefined {
    if (this.state.activeMenuId !== undefined
      && !this.state.activeMenuId.startsWith('inspector-')) {
      this.closeMenu();
      return 'menu';
    }
    if (this.state.paletteScope !== undefined) {
      this.closePalette();
      return 'palette';
    }
    if (this.state.focusDepth !== 1) {
      this.showAll();
      return 'focus';
    }
    if (this.state.temporaryRevealEntityId !== undefined) {
      this.clearTemporaryReveal();
      return 'temporaryReveal';
    }
    return undefined;
  }
}

export function createExplorerStore(
  initial: ExplorerStateOverrides | ExplorerStoreState = {},
): ExplorerStore {
  return new ExplorerStore(initial);
}
