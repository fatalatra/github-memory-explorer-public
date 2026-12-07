import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { X } from 'lucide-react';

import baseline from '../../resources/baseline-v2.json';
import type {
  Entity,
  ExplorerState,
  LayoutName,
  PersistedSettings,
  ProductLayoutName,
  RefreshProgress,
  RetrievalStatus,
  SnapshotV2,
} from '../shared/contracts';
import type { DesktopApi } from '../shared/contracts';
import type { ExplorerAction } from './app/actions';
import { getAvailableActions } from './app/actions';
import { requestedE2eRecoveryScenario } from './app/e2e-recovery-scenario';
import { createExplorerStore } from './app/explorer-store';
import type { StructuralScope } from './app/explorer-store';
import {
  formatGraphifyFileChangedStatus,
  formatGraphifyImportStats,
  graphifyImportErrorMessage,
  resolveGraphifyDialogPick,
} from './app/graphify-import-status';
import {
  formatGraphExportStats,
  graphExportErrorMessage,
} from './app/graph-export-status';
import { createSettingsSaveQueue } from './app/settings-save-queue';
import {
  isEditableKeyboardTarget,
  resolveKeyboardCommand,
} from './app/keyboard';
import { buildSearchIndex } from './app/search-index';
import type { SearchResult } from './app/search-index';
import {
  createSnapshotOperationCoordinator,
  type SnapshotOperationKind,
  type SnapshotOperationToken,
} from './app/snapshot-operations';
import { runStartupRefresh } from './app/startup-refresh';
import { buildPaletteQueryPreview } from './app/palette-query';
import {
  resolveRefreshOutcome,
  shouldApplyRefreshProgress,
} from './app/refresh-status';
import { AppShell, useModalFocus } from './components/AppShell';
import { AppTitlebar } from './components/AppTitlebar';
import { CommandBar } from './components/CommandBar';
import { CommandPalette } from './components/CommandPalette';
import { GraphControls } from './components/GraphControls';
import { Inspector } from './components/Inspector';
import type { InspectorLink, InspectorTab } from './components/Inspector';
import { LeftNav } from './components/LeftNav';
import type { NavigationEntity } from './components/LeftNav';
import { NodeBrowser } from './components/NodeBrowser';
import { ProductState } from './components/ProductState';
import { SettingsDialog } from './components/SettingsDialog';
import { StatusBar } from './components/StatusBar';
import type { EffectsDiagnostics } from './effects';
import { createGraph } from './graph/create-graph';
import { runQuery } from './graph/query';
import type { ImportCycle, ImportCycleAnalysis } from './graph/cycles';
import { mapCycleToHighlight, mapQueryOutcomeToHighlight, type QueryHighlight } from './graph/query-highlight';
import type {
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
} from './graph/graph-view';
import { LayoutRegistry } from './graph/layout-registry';
import { resolveInspectorLinks } from './graph/inspector-links';
import {
  hasRenderableProjection,
  resolveProjectionRecovery,
  retainProjectionAfterFailure,
  type ProjectionRecoveryState,
} from './graph/projection-recovery';
import { BlueprintView } from './modes/BlueprintView';
import { GalaxyView } from './modes/GalaxyView';
import type { SystemMapCameraSnapshot } from './modes/system-map-camera';
import {
  isProductLayout,
  MODE_PRESENTATION_LABELS,
  PRODUCT_MODE_SHORTCUT_REFERENCE,
} from './graph/mode-visual-language';

declare global {
  interface Window {
    readonly desktopApi: DesktopApi;
  }
}

const bundledSnapshot = baseline as SnapshotV2;
const e2eRecoveryScenario = requestedE2eRecoveryScenario();
const emptySnapshot: SnapshotV2 = Object.freeze({
  schemaVersion: 2,
  refreshScopeVersion: 1,
  owner: 'fatalatra',
  generatedAt: 'Unavailable',
  sanitizerVersion: 'unavailable',
  entities: [],
  relationships: [],
  layouts: { galaxy: {}, blueprint: {}, chronicle: {} },
  coverage: {},
});
const explorerStore = createExplorerStore();

function validProjectionOrUndefined(snapshot: SnapshotV2): SnapshotV2 | undefined {
  return hasRenderableProjection(snapshot) ? snapshot : undefined;
}

const INITIAL_EFFECTS_DIAGNOSTICS: EffectsDiagnostics = Object.freeze({
  preference: 'auto',
  tier: 'ultra',
  status: 'fallback',
  motionState: 'idle',
  fieldCount: 0,
  streamCount: 0,
  ambientSpriteCount: 0,
  burstCount: 0,
  activeRafCount: 0,
  errorCount: 0,
  maxCoordinateDriftCssPx: 0,
});

function sameEffectsDiagnostics(left: EffectsDiagnostics, right: EffectsDiagnostics): boolean {
  return left.preference === right.preference
    && left.tier === right.tier
    && left.status === right.status
    && left.motionState === right.motionState
    && left.fieldCount === right.fieldCount
    && left.streamCount === right.streamCount
    && left.ambientSpriteCount === right.ambientSpriteCount
    && left.burstCount === right.burstCount
    && left.activeRafCount === right.activeRafCount
    && left.errorCount === right.errorCount
    && left.maxCoordinateDriftCssPx === right.maxCoordinateDriftCssPx;
}

const modeLabels: Readonly<Record<ProductLayoutName, string>> = MODE_PRESENTATION_LABELS;

function compareLabel(left: Entity, right: Entity): number {
  return left.label.localeCompare(right.label, 'en-US');
}

function repositoryRetrieval(snapshot: SnapshotV2, repository: Entity): RetrievalStatus {
  const records = Object.entries(snapshot.coverage)
    .filter(([key]) => key.startsWith(`${repository.label}:`))
    .map(([, coverage]) => coverage.retrieval);
  if (records.includes('stale')) return 'stale';
  if (records.includes('partial')) return 'partial';
  return 'complete';
}

function scopeForEntity(entity: Entity): StructuralScope | undefined {
  if (entity.type === 'owner') return { kind: 'owner', id: entity.id };
  if (entity.type === 'domain') return { kind: 'domain', id: entity.id };
  if (entity.type === 'repository') return { kind: 'repository', id: entity.id };
  return undefined;
}

function scopeLabel(entityById: ReadonlyMap<string, Entity>, scope: StructuralScope | undefined): string {
  if (scope === undefined || scope.kind === 'owner') return 'All memory';
  return entityById.get(scope.id)?.label ?? 'Current scope';
}

function matchesStateScope(entity: Entity, state: ExplorerState): boolean {
  const structuralScope = state.structuralScope;
  if (structuralScope?.kind === 'domain') {
    const domainId = entity.type === 'domain' ? entity.id : entity.domainId;
    if (domainId !== structuralScope.id) return false;
  }
  if (structuralScope?.kind === 'repository') {
    const repositoryId = entity.type === 'repository' ? entity.id : entity.repositoryId;
    if (repositoryId !== structuralScope.id) return false;
  }
  if (state.filters.domains.length > 0) {
    const domainId = entity.type === 'domain' ? entity.id : entity.domainId;
    if (!state.filters.domains.includes(domainId ?? '')) return false;
  }
  if (state.filters.repositories.length > 0) {
    const repositoryId = entity.type === 'repository' ? entity.id : entity.repositoryId;
    if (!state.filters.repositories.includes(repositoryId ?? '')) return false;
  }
  if (state.filters.types.length > 0 && !state.filters.types.includes(entity.type)) return false;
  if (state.filters.from !== undefined && (entity.timestamp === undefined || entity.timestamp < state.filters.from)) return false;
  if (state.filters.to !== undefined && (entity.timestamp === undefined || entity.timestamp > state.filters.to)) return false;
  return true;
}

function selectedHistory(entityById: ReadonlyMap<string, Entity>): readonly Entity[] {
  const seen = new Set<string>();
  const items: Entity[] = [];
  for (const location of [...explorerStore.getNavigationHistory()].reverse()) {
    if (location.selectedEntityId === undefined || seen.has(location.selectedEntityId)) continue;
    const entity = entityById.get(location.selectedEntityId);
    if (entity === undefined) continue;
    seen.add(entity.id);
    items.push(entity);
    if (items.length === 5) break;
  }
  return items;
}

function inspectorLinks(
  snapshot: SnapshotV2,
  entityById: ReadonlyMap<string, Entity>,
  entity: Entity | undefined,
): readonly InspectorLink[] {
  return resolveInspectorLinks(snapshot.relationships, entityById, entity?.id);
}

function inspectorHistory(snapshot: SnapshotV2, entity: Entity | undefined): readonly Entity[] {
  if (entity === undefined) return [];
  const repositoryId = entity.type === 'repository' ? entity.id : entity.repositoryId;
  if (repositoryId === undefined) return [];
  return snapshot.entities
    .filter((candidate) => candidate.repositoryId === repositoryId && candidate.timestamp !== undefined)
    .sort((left, right) => (right.timestamp ?? '').localeCompare(left.timestamp ?? ''))
    .slice(0, 8);
}

function currentInspectorTab(activeMenuId: string | undefined): InspectorTab {
  if (activeMenuId === 'inspector-links') return 'links';
  if (activeMenuId === 'inspector-history') return 'history';
  return 'details';
}

function filterLabels(
  entityById: ReadonlyMap<string, Entity>,
  state: ExplorerState,
): readonly string[] {
  const labels: string[] = [];
  if (state.structuralScope !== undefined) labels.push(scopeLabel(entityById, state.structuralScope));
  labels.push(...state.filters.domains.map((id) => entityById.get(id)?.label ?? id));
  labels.push(...state.filters.repositories.map((id) => entityById.get(id)?.label ?? id));
  labels.push(...state.filters.types);
  if (state.filters.from !== undefined) labels.push(`From ${state.filters.from}`);
  if (state.filters.to !== undefined) labels.push(`To ${state.filters.to}`);
  return labels;
}

function KeyboardReference({ onClose }: { onClose: () => void }) {
  const dialogRef = useModalFocus<HTMLElement>(true, onClose);
  const shortcuts = [
    ['Search or command', 'Ctrl K'],
    ['Search current view', 'Ctrl F'],
    [PRODUCT_MODE_SHORTCUT_REFERENCE.label, PRODUCT_MODE_SHORTCUT_REFERENCE.shortcut],
    ['Back / forward', 'Alt Left / Right'],
    ['Previous / next entity', 'Arrows or K / J'],
    ['Activate / open on GitHub', 'Enter / Ctrl Enter'],
    ['Focus selected entity', 'F'],
    ['Zoom / reset camera', '+ / - / 0'],
    ['Close one transient layer', 'Esc'],
    ['Keyboard reference', '?'],
  ] as const;
  return (
    <div className="modal-layer" role="presentation">
      <section
        ref={dialogRef}
        className="keyboard-dialog modal-surface"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div><span className="eyebrow">Keyboard</span><h2>Command shortcuts</h2></div>
          <button
            data-dialog-initial-focus="true"
            className="icon-button control"
            type="button"
            aria-label="Close keyboard reference"
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <dl className="shortcut-list">
          {shortcuts.map(([label, shortcut]) => <div key={label}><dt>{label}</dt><dd><kbd>{shortcut}</kbd></dd></div>)}
        </dl>
      </section>
    </div>
  );
}

const visuallyHiddenStyle: CSSProperties = Object.freeze({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
});

interface SourceRecoveryDialogProps {
  readonly owner: string;
  readonly sourceLabel: string;
  readonly generatedAt: string;
  readonly refreshStatus: string;
  readonly refreshing: boolean;
  readonly busy: boolean;
  readonly onRefresh: () => void;
  readonly onCancel: () => void;
  readonly onRestorePrevious: () => void;
  readonly onResetBundled: () => void;
  readonly onImportGraphify: () => void;
  readonly onClose: () => void;
}

function SourceRecoveryDialog({
  owner,
  sourceLabel,
  generatedAt,
  refreshStatus,
  refreshing,
  busy,
  onRefresh,
  onCancel,
  onRestorePrevious,
  onResetBundled,
  onImportGraphify,
  onClose,
}: SourceRecoveryDialogProps) {
  const dialogRef = useModalFocus<HTMLElement>(true, onClose);
  return (
    <div className="modal-layer" role="presentation">
      <section
        ref={dialogRef}
        className="settings-dialog modal-surface"
        role="dialog"
        aria-modal="true"
        aria-label="Source and recovery"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div><span className="eyebrow">Desktop source</span><h2>Source and recovery</h2></div>
          <button
            data-dialog-initial-focus="true"
            className="icon-button control"
            type="button"
            aria-label="Close source and recovery"
            onClick={onClose}
          ><X size={17} aria-hidden="true" /></button>
        </header>
        <div className="settings-body">
          <section className="settings-section" aria-label="Snapshot identity">
            <dl className="settings-facts">
              <dt>Owner</dt><dd>@{owner}</dd>
              <dt>Active source</dt><dd>{sourceLabel}</dd>
              <dt>Generated</dt><dd>{generatedAt}</dd>
              <dt>Refresh</dt><dd>{refreshStatus}</dd>
            </dl>
          </section>
          <section className="settings-section" aria-label="Snapshot actions">
            <div className="panel-toggles">
              <button className="control" type="button" aria-label="Refresh snapshot" onClick={onRefresh} disabled={busy}>Refresh snapshot</button>
              {refreshing ? <button className="control" type="button" aria-label="Cancel refresh" onClick={onCancel}>Cancel refresh</button> : null}
              <button className="control" type="button" aria-label="Restore previous snapshot" onClick={onRestorePrevious} disabled={busy}>Restore previous</button>
              <button className="control" type="button" aria-label="Reset to bundled snapshot" onClick={onResetBundled} disabled={busy}>Reset bundled</button>
              <button className="control" type="button" aria-label="Import Graphify graph.json" onClick={onImportGraphify} disabled={busy}>Import Graphify…</button>
            </div>
          </section>
        </div>
      </section>
    </div>
  );
}

function useSystemReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => (
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  ));
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (query === undefined) return undefined;
    const update = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener('change', update);
    setReduced(query.matches);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<SnapshotV2>(() => (
    e2eRecoveryScenario === 'empty-first-run'
      ? emptySnapshot
      : validProjectionOrUndefined(bundledSnapshot) ?? emptySnapshot
  ));
  const snapshotRef = useRef(snapshot);
  const snapshotGenerationRef = useRef(0);
  const [snapshotGeneration, setSnapshotGeneration] = useState(0);
  const [sourceLabel, setSourceLabel] = useState('Bundled snapshot');
  const [refreshProgress, setRefreshProgress] = useState<RefreshProgress>();
  const [refreshStatus, setRefreshStatus] = useState('Ready');
  // P2.5: path of the last successful Graphify import (drives the re-import
  // palette action); also refreshed by graphify:file-changed push events.
  const [graphifyReimportPath, setGraphifyReimportPath] = useState<string | undefined>(undefined);
  const [projectionRecovery, setProjectionRecovery] = useState<ProjectionRecoveryState>(() => (
    e2eRecoveryScenario === 'empty-first-run'
      ? resolveProjectionRecovery(undefined, [])
      : resolveProjectionRecovery(validProjectionOrUndefined(bundledSnapshot), bundledSnapshot.entities)
  ));
  const [projectionRetryEpoch, setProjectionRetryEpoch] = useState(0);
  const [activeOperation, setActiveOperation] = useState<SnapshotOperationKind>();
  const [cameraRatio, setCameraRatio] = useState(1);
  const systemMapCameraStateRef = useRef<SystemMapCameraSnapshot | undefined>(undefined);
  const [graphReady, setGraphReady] = useState(false);
  const [initialSnapshotLoaded, setInitialSnapshotLoaded] = useState(false);
  const [initialSettingsLoaded, setInitialSettingsLoaded] = useState(false);
  const [snapshotInteractive, setSnapshotInteractive] = useState(false);
  const [graphRendererReadyMode, setGraphRendererReadyMode] = useState<LayoutName>();
  const [graphLayoutSettledMode, setGraphLayoutSettledMode] = useState<LayoutName>();
  const [modeTransitionStatus, setModeTransitionStatus] = useState<'idle' | 'running' | 'complete'>('idle');
  const [queryHighlight, setQueryHighlight] = useState<QueryHighlight | null>(null);
  const [queryNotice, setQueryNotice] = useState<string | null>(null);
  const [cycleAnalysis, setCycleAnalysis] = useState<ImportCycleAnalysis | null>(null);
  const [effectsDiagnostics, setEffectsDiagnostics] = useState<EffectsDiagnostics>(
    INITIAL_EFFECTS_DIAGNOSTICS,
  );
  const graphViewRef = useRef<GraphView | null>(null);
  const snapshotInteractiveMarkedRef = useRef(false);
  const settledLayoutRef = useRef<LayoutName | undefined>(undefined);
  const initialSnapshotPromiseRef = useRef<Promise<SnapshotV2> | undefined>(undefined);
  const startupRefreshStartedRef = useRef(false);
  const refreshTerminalRef = useRef(false);
  const projectionRetryInProgressRef = useRef(false);
  const activeLayoutTransitionRef = useRef<{
    readonly layout: LayoutName;
    readonly generation: number;
    readonly modeTransition: boolean;
  } | undefined>(undefined);
  const operationCoordinatorRef = useRef(createSnapshotOperationCoordinator());
  const settingsReadyRef = useRef(false);
  const settingsSaveQueueRef = useRef<ReturnType<typeof createSettingsSaveQueue> | undefined>(
    undefined,
  );
  if (settingsSaveQueueRef.current === undefined) {
    settingsSaveQueueRef.current = createSettingsSaveQueue(
      (settings) => window.desktopApi.saveSettings(settings),
    );
  }
  const settingsSaveQueue = settingsSaveQueueRef.current;
  const state = useSyncExternalStore(
    explorerStore.subscribe,
    explorerStore.getState,
    explorerStore.getState,
  );
  const osReducedMotion = useSystemReducedMotion();
  const effectiveReducedMotion = osReducedMotion || state.reducedMotion;
  const busy = activeOperation !== undefined;
  const refreshing = activeOperation === 'refresh';
  const hasValidProjection = hasRenderableProjection(snapshot);
  snapshotRef.current = snapshot;

  const entityById = useMemo(
    () => new Map(snapshot.entities.map((entity) => [entity.id, entity])),
    [snapshot],
  );
  const ownerEntity = useMemo(() => {
    return snapshot.entities.find((entity) => entity.type === 'owner');
  }, [snapshot]);
  const searchIndex = useMemo(() => buildSearchIndex(snapshot.entities), [snapshot]);
  const graph = useMemo(() => createGraph(snapshot), [snapshot]);
  const layouts = useMemo(
    () => new LayoutRegistry(snapshot.layouts, graph.nodes()),
    [graph, snapshot],
  );
  const repositories = useMemo<readonly NavigationEntity[]>(() => snapshot.entities
    .filter((entity) => entity.type === 'repository')
    .sort(compareLabel)
    .map((entity) => ({
      entity,
      count: snapshot.entities.filter((candidate) => candidate.repositoryId === entity.id).length,
      retrieval: repositoryRetrieval(snapshot, entity),
    })), [snapshot]);
  const domains = useMemo<readonly NavigationEntity[]>(() => snapshot.entities
    .filter((entity) => entity.type === 'domain')
    .sort(compareLabel)
    .map((entity) => ({
      entity,
      count: repositories.filter((candidate) => candidate.entity.domainId === entity.id).length,
    })), [repositories, snapshot]);
  const hasPartialCoverage = useMemo(() => Object.values(snapshot.coverage).some(
    (coverage) => coverage.retrieval !== 'complete' || coverage.safety !== 'clean',
  ), [snapshot]);
  const coverageLabel = hasPartialCoverage ? 'Partial coverage' : 'Complete coverage';
  const sourceRetrieval: RetrievalStatus = Object.values(snapshot.coverage).some(
    (coverage) => coverage.retrieval === 'stale',
  ) ? 'stale' : hasPartialCoverage ? 'partial' : 'complete';
  const currentScopeLabel = scopeLabel(entityById, state.structuralScope);
  const isFiltered = state.structuralScope !== undefined
    || state.filters.domains.length > 0
    || state.filters.repositories.length > 0
    || state.filters.types.length > 0
    || state.filters.from !== undefined
    || state.filters.to !== undefined;
  const visibleEntities = useMemo(() => {
    const visible = snapshot.entities.filter((entity) => matchesStateScope(entity, state));
    const revealed = state.temporaryRevealEntityId === undefined
      ? undefined
      : entityById.get(state.temporaryRevealEntityId);
    if (revealed !== undefined && !visible.some((entity) => entity.id === revealed.id)) visible.push(revealed);
    return visible;
  }, [entityById, snapshot, state]);
  const browserEntities = useMemo(() => [...visibleEntities].sort((left, right) => (
    compareLabel(left, right) || left.id.localeCompare(right.id, 'en-US')
  )), [visibleEntities]);
  const searchResults = useMemo(
    () => searchIndex.search(state.query, {
      filters: state.filters,
      structuralScope: state.structuralScope,
    }),
    [searchIndex, state.filters, state.query, state.structuralScope],
  );
  const queryPreview = useMemo(
    () => buildPaletteQueryPreview(graph, state.query),
    [graph, state.query],
  );
  const supportedActions = useMemo(
    () => getAvailableActions(state, snapshot.entities, {
      graphifyReimportPath,
      expertCommands: state.expertCommands,
    }),
    [graphifyReimportPath, snapshot, state],
  );
  const inspectorEntity = state.inspectorEntityId === undefined
    ? undefined
    : entityById.get(state.inspectorEntityId);
  const selectedLinks = useMemo(
    () => inspectorLinks(snapshot, entityById, inspectorEntity),
    [entityById, inspectorEntity, snapshot],
  );
  const selectedActivity = useMemo(
    () => inspectorHistory(snapshot, inspectorEntity),
    [inspectorEntity, snapshot],
  );
  const repositoryLabel = inspectorEntity?.repositoryId === undefined
    ? undefined
    : entityById.get(inspectorEntity.repositoryId)?.label;
  const pinned = state.savedPinIds.flatMap((id) => {
    const entity = entityById.get(id);
    return entity === undefined ? [] : [entity];
  });
  const recent = selectedHistory(entityById);

  const acceptSnapshot = useCallback((value: SnapshotV2, label: string): boolean => {
    if (!hasRenderableProjection(value)) {
      setProjectionRecovery(retainProjectionAfterFailure(
        validProjectionOrUndefined(snapshotRef.current),
        new Error('snapshot did not contain a renderable map'),
      ).state);
      return false;
    }
    const generation = snapshotGenerationRef.current + 1;
    snapshotGenerationRef.current = generation;
    setSnapshot(value);
    setSnapshotGeneration(generation);
    setSourceLabel(label);
    setQueryHighlight(null);
    setQueryNotice(null);
    setCycleAnalysis(null);
    setProjectionRecovery(resolveProjectionRecovery(value, value.entities));
    projectionRetryInProgressRef.current = false;
    explorerStore.reconcileLoadedEntities(value.entities.map((entity) => entity.id));
    return true;
  }, []);

  const handleProjectionFailure = useCallback((error: unknown) => {
    setProjectionRecovery(retainProjectionAfterFailure(validProjectionOrUndefined(snapshotRef.current), error).state);
    setRefreshStatus('Map update failed; last-known-good projection retained');
  }, []);

  const handleProjectionRecovered = useCallback(() => {
    if (!projectionRetryInProgressRef.current) return;
    projectionRetryInProgressRef.current = false;
    setProjectionRecovery(resolveProjectionRecovery(
      validProjectionOrUndefined(snapshotRef.current),
      snapshotRef.current.entities,
    ));
    setRefreshStatus('Map projection recovered in place');
  }, []);

  const retryProjection = useCallback(() => {
    if (!hasRenderableProjection(snapshotRef.current)) return;
    projectionRetryInProgressRef.current = true;
    setProjectionRecovery(resolveProjectionRecovery(
      validProjectionOrUndefined(snapshotRef.current),
      snapshotRef.current.entities,
      { refreshing: true },
    ));
    setRefreshStatus('Retrying map projection in place');
    setProjectionRetryEpoch((current) => current + 1);
  }, []);

  const handleEffectsDiagnostics = useCallback((value: EffectsDiagnostics) => {
    setEffectsDiagnostics((current) => sameEffectsDiagnostics(current, value) ? current : value);
  }, []);

  const handleGraphReady = useCallback((view: GraphView | null) => {
    graphViewRef.current = view;
    setGraphReady(view !== null);
    setCameraRatio(1);
  }, []);

  const handleRendererReady = useCallback((layout: LayoutName) => {
    if (explorerStore.getState().mode !== layout) return;
    performance.clearMarks('gme:graph-renderer-ready');
    performance.mark('gme:graph-renderer-ready');
    window.dispatchEvent(new CustomEvent('gme:graph-renderer-ready', { detail: { layout } }));
    setGraphRendererReadyMode(layout);
    setGraphLayoutSettledMode(undefined);
  }, []);

  const handleTransitionStart = useCallback((boundary: LayoutTransitionBoundary) => {
    if (explorerStore.getState().mode !== boundary.layout) return;
    const modeTransition = !effectiveReducedMotion
      && boundary.animated
      && settledLayoutRef.current !== undefined
      && settledLayoutRef.current !== boundary.layout;
    activeLayoutTransitionRef.current = {
      layout: boundary.layout,
      generation: boundary.generation,
      modeTransition,
    };
    setGraphLayoutSettledMode(undefined);
    if (!modeTransition) return;
    performance.clearMarks('gme:mode-transition-start');
    performance.clearMarks('gme:mode-transition-complete');
    performance.mark('gme:mode-transition-start');
    window.dispatchEvent(new CustomEvent('gme:mode-transition-start', { detail: boundary }));
    setModeTransitionStatus('running');
  }, [effectiveReducedMotion]);

  const handleLayoutSettled = useCallback((boundary: LayoutSettledBoundary) => {
    const active = activeLayoutTransitionRef.current;
    if (explorerStore.getState().mode !== boundary.layout
      || active?.layout !== boundary.layout
      || active.generation !== boundary.generation) return;
    settledLayoutRef.current = boundary.layout;
    performance.clearMarks('gme:graph-layout-settled');
    performance.mark('gme:graph-layout-settled');
    window.dispatchEvent(new CustomEvent('gme:graph-layout-settled', { detail: boundary }));
    setGraphLayoutSettledMode(boundary.layout);
    if (!active.modeTransition) return;
    performance.mark('gme:mode-transition-complete');
    window.dispatchEvent(new CustomEvent('gme:mode-transition-complete', { detail: boundary }));
    setModeTransitionStatus('complete');
  }, []);

  const beginSnapshotOperation = useCallback((kind: SnapshotOperationKind) => {
    const token = operationCoordinatorRef.current.begin(kind);
    if (token !== undefined) setActiveOperation(kind);
    return token;
  }, []);

  const finishSnapshotOperation = useCallback((token: SnapshotOperationToken) => {
    if (!operationCoordinatorRef.current.finish(token)) return false;
    setActiveOperation(undefined);
    return true;
  }, []);

  const refreshSnapshot = useCallback((source: 'startup' | 'manual' = 'manual') => {
    const token = beginSnapshotOperation('refresh');
    if (token === undefined) return;
    refreshTerminalRef.current = false;
    setRefreshProgress(undefined);
    setRefreshStatus(source === 'startup' ? 'Startup refresh starting' : 'Refresh starting');
    setProjectionRecovery(resolveProjectionRecovery(validProjectionOrUndefined(snapshotRef.current), snapshotRef.current.entities, {
      refreshing: true,
    }));
    void window.desktopApi.refresh().then((result) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return;
      const presentation = resolveRefreshOutcome(source, result.status);
      refreshTerminalRef.current = true;
      if (!presentation.shouldAcceptSnapshot) {
        setProjectionRecovery(resolveProjectionRecovery(
          validProjectionOrUndefined(snapshotRef.current),
          snapshotRef.current.entities,
        ));
        setRefreshStatus(presentation.statusText);
        return;
      }
      const accepted = acceptSnapshot(result.snapshot, 'Current local snapshot');
      setRefreshStatus(accepted
        ? presentation.statusText
        : resolveRefreshOutcome(source, 'failed').statusText);
    }).catch(() => {
      if (operationCoordinatorRef.current.isCurrent(token)) {
        refreshTerminalRef.current = true;
        setProjectionRecovery(retainProjectionAfterFailure(
          validProjectionOrUndefined(snapshotRef.current),
          new Error('refresh request failed'),
        ).state);
        setRefreshStatus(resolveRefreshOutcome(source, 'failed').statusText);
      }
    }).finally(() => {
      if (finishSnapshotOperation(token)) setRefreshProgress(undefined);
    });
  }, [acceptSnapshot, beginSnapshotOperation, finishSnapshotOperation]);

  useEffect(() => () => operationCoordinatorRef.current.invalidate(), []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.desktopApi.onRefreshProgress((progress) => {
      if (!active || !shouldApplyRefreshProgress(refreshTerminalRef.current)) return;
      setRefreshProgress(progress);
      setRefreshStatus(`${progress.stage} ${progress.completed} of ${progress.total}`);
    });
    const initialSnapshotPromise = initialSnapshotPromiseRef.current ?? (
      initialSnapshotPromiseRef.current = window.desktopApi.loadSnapshot()
    );
    void initialSnapshotPromise.then((value) => {
      if (!active) return;
      if (e2eRecoveryScenario === 'empty-first-run') {
        setProjectionRecovery(resolveProjectionRecovery(undefined, []));
        setRefreshStatus('No valid map available');
      } else {
        const accepted = acceptSnapshot(value, 'Current local snapshot');
        setRefreshStatus(accepted ? 'Snapshot ready' : 'Current snapshot rejected; last-known-good snapshot retained');
      }
      setInitialSnapshotLoaded(true);
    }).catch(() => {
      if (active) {
        setProjectionRecovery(retainProjectionAfterFailure(
          validProjectionOrUndefined(snapshotRef.current),
          new Error('initial snapshot load failed'),
        ).state);
        setRefreshStatus('Bundled snapshot loaded; current snapshot unavailable');
        setInitialSnapshotLoaded(true);
      }
    });
    if (new URLSearchParams(window.location.search).get('startupRefresh') !== 'disabled') {
      void runStartupRefresh({
        initialLoad: initialSnapshotPromise,
        startRefresh: () => {
          if (startupRefreshStartedRef.current) return;
          startupRefreshStartedRef.current = true;
          refreshSnapshot('startup');
        },
        onInitialLoadFailure: () => {
          if (!active) return;
          setProjectionRecovery(retainProjectionAfterFailure(
            validProjectionOrUndefined(snapshotRef.current),
            new Error('initial snapshot load failed'),
          ).state);
        },
        isActive: () => active,
      });
    }
    void window.desktopApi.loadSettings().then((settings) => {
      if (!active) return;
      settingsSaveQueue.markPersisted(settings);
      settingsReadyRef.current = true;
      explorerStore.setState({
        savedPinIds: settings.savedPinIds,
        inspectorMode: settings.inspectorMode,
        panelWidths: settings.panelWidths,
        collapsedPanels: settings.collapsedPanels,
        density: settings.density,
        effectsQuality: settings.effectsQuality,
        reducedMotion: settings.reducedMotion,
        expertCommands: settings.expertCommands,
        mode: isProductLayout(settings.lastMode) ? settings.lastMode : 'galaxy',
      });
      setInitialSettingsLoaded(true);
    }).catch(() => {
      settingsReadyRef.current = true;
      setRefreshStatus('Default settings loaded');
      setInitialSettingsLoaded(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [acceptSnapshot, refreshSnapshot, settingsSaveQueue]);

  useEffect(() => {
    if (!initialSnapshotLoaded || !initialSettingsLoaded || snapshotInteractiveMarkedRef.current) return undefined;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled || snapshotInteractiveMarkedRef.current) return;
      snapshotInteractiveMarkedRef.current = true;
      performance.clearMarks('gme:snapshot-interactive');
      performance.mark('gme:snapshot-interactive');
      window.dispatchEvent(new CustomEvent('gme:snapshot-interactive'));
      setSnapshotInteractive(true);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [initialSettingsLoaded, initialSnapshotLoaded]);

  useEffect(() => {
    if (!settingsReadyRef.current) return;
    const settings: PersistedSettings = {
      savedPinIds: [...state.savedPinIds],
      inspectorMode: state.inspectorMode,
      panelWidths: { ...state.panelWidths },
      collapsedPanels: { ...state.collapsedPanels },
      density: state.density,
      effectsQuality: state.effectsQuality,
      reducedMotion: state.reducedMotion,
      expertCommands: state.expertCommands,
      lastMode: state.mode,
    };
    void settingsSaveQueue.enqueue(settings).catch(() => {
      setRefreshStatus('Settings could not be saved');
    });
  }, [
    state.collapsedPanels,
    state.density,
    state.effectsQuality,
    state.expertCommands,
    state.inspectorMode,
    state.mode,
    state.panelWidths,
    state.reducedMotion,
    state.savedPinIds,
    settingsSaveQueue,
  ]);

  const cancelRefresh = useCallback(() => {
    void window.desktopApi.cancelRefresh().then(() => {
      setRefreshStatus('Refresh cancelled');
    }).catch(() => {
      setRefreshStatus('Refresh cancellation failed');
    });
  }, []);

  const restorePrevious = useCallback(() => {
    const token = beginSnapshotOperation('restore');
    if (token === undefined) return;
    setRefreshStatus('Restoring previous snapshot');
    void window.desktopApi.restorePrevious().then((value) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return;
      acceptSnapshot(value, 'Previous local snapshot');
      setRefreshStatus('Previous snapshot restored');
    }).catch(() => {
      if (operationCoordinatorRef.current.isCurrent(token)) setRefreshStatus('Previous snapshot is unavailable');
    }).finally(() => { finishSnapshotOperation(token); });
  }, [acceptSnapshot, beginSnapshotOperation, finishSnapshotOperation]);

  const resetBundled = useCallback(() => {
    const token = beginSnapshotOperation('reset');
    if (token === undefined) return;
    setRefreshStatus('Resetting to bundled snapshot');
    void window.desktopApi.resetBundled().then((value) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return;
      acceptSnapshot(value, 'Bundled snapshot');
      setRefreshStatus('Bundled snapshot restored');
    }).catch(() => {
      if (operationCoordinatorRef.current.isCurrent(token)) setRefreshStatus('Bundled snapshot reset failed');
    }).finally(() => { finishSnapshotOperation(token); });
  }, [acceptSnapshot, beginSnapshotOperation, finishSnapshotOperation]);

  // Shared import+reload body for the palette import action and the P2.5
  // re-import action. Resolves after the import attempt (the snapshot reload
  // stays fire-and-forget, as before); never rejects.
  const runGraphifyImport = useCallback((filePath: string, token: SnapshotOperationToken) => {
    setRefreshStatus('Importing Graphify snapshot');
    return window.desktopApi.importGraphifySnapshot(filePath).then((stats) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return;
      setGraphifyReimportPath(filePath);
      // Reload through the standard load path: the service has already
      // promoted the converted snapshot, so loadCurrent returns it.
      void window.desktopApi.loadSnapshot().then((value) => {
        if (!operationCoordinatorRef.current.isCurrent(token)) return;
        const accepted = acceptSnapshot(value, 'Imported Graphify snapshot');
        setRefreshStatus(accepted
          ? formatGraphifyImportStats(stats)
          : 'Imported snapshot rejected; last-known-good snapshot retained');
      }).catch(() => {
        if (operationCoordinatorRef.current.isCurrent(token)) {
          setRefreshStatus('Graphify snapshot imported; restart the app to load it');
        }
      });
    }).catch((error: unknown) => {
      // Import failed before promote: the current map stays untouched.
      if (operationCoordinatorRef.current.isCurrent(token)) {
        setRefreshStatus(graphifyImportErrorMessage(error));
      }
    });
  }, [acceptSnapshot]);

  const importGraphify = useCallback(() => {
    const token = beginSnapshotOperation('import');
    if (token === undefined) return;
    setRefreshStatus('Choose a Graphify graph.json file');
    void window.desktopApi.pickGraphifyJsonFile().then((filePath) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return undefined;
      const pick = resolveGraphifyDialogPick(filePath);
      if (pick.kind === 'cancelled') {
        setRefreshStatus('Graphify import cancelled');
        return undefined;
      }
      return runGraphifyImport(pick.filePath, token);
    }).catch(() => {
      if (operationCoordinatorRef.current.isCurrent(token)) {
        setRefreshStatus('Graphify file dialog is unavailable');
      }
    }).finally(() => { finishSnapshotOperation(token); });
  }, [beginSnapshotOperation, finishSnapshotOperation, runGraphifyImport]);

  // P2.5: re-import the last successfully imported graph file, no dialog.
  const reimportGraphify = useCallback(() => {
    if (graphifyReimportPath === undefined) return;
    const token = beginSnapshotOperation('import');
    if (token === undefined) return;
    void runGraphifyImport(graphifyReimportPath, token)
      .finally(() => { finishSnapshotOperation(token); });
  }, [graphifyReimportPath, beginSnapshotOperation, finishSnapshotOperation, runGraphifyImport]);

  // P2.6: export the current snapshot as a committable .graphify/graph.json
  // inside a user-picked repository. The map is never touched — outcomes
  // (success, cancel, failure) surface only as status-line copy.
  const exportGraphRepo = useCallback(() => {
    const token = beginSnapshotOperation('export');
    if (token === undefined) return;
    setRefreshStatus('Choose a repository directory');
    void window.desktopApi.pickRepoDirectory().then((repoPath) => {
      if (!operationCoordinatorRef.current.isCurrent(token)) return undefined;
      const pick = resolveGraphifyDialogPick(repoPath);
      if (pick.kind === 'cancelled') {
        setRefreshStatus('Graph export cancelled');
        return undefined;
      }
      return window.desktopApi.exportGraphToRepo(pick.filePath).then((stats) => {
        if (operationCoordinatorRef.current.isCurrent(token)) {
          setRefreshStatus(formatGraphExportStats(stats));
        }
      });
    }).catch((error: unknown) => {
      if (operationCoordinatorRef.current.isCurrent(token)) {
        setRefreshStatus(graphExportErrorMessage(error));
      }
    }).finally(() => { finishSnapshotOperation(token); });
  }, [beginSnapshotOperation, finishSnapshotOperation]);

  // P2.5: hot-reload notification — the watched graph file changed on disk.
  // Never auto-imports; asks the user and arms the re-import palette action.
  useEffect(() => {
    let active = true;
    const unsubscribe = window.desktopApi.onGraphifyFileChanged((event) => {
      if (!active) return;
      setGraphifyReimportPath(event.path);
      setRefreshStatus(formatGraphifyFileChangedStatus(event));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const moveSelection = useCallback((direction: -1 | 1) => {
    if (browserEntities.length === 0) return;
    const selectedIndex = browserEntities.findIndex((entity) => entity.id === explorerStore.getState().selectedEntityId);
    const nextIndex = selectedIndex < 0
      ? direction > 0 ? 0 : browserEntities.length - 1
      : (selectedIndex + direction + browserEntities.length) % browserEntities.length;
    explorerStore.select(browserEntities[nextIndex].id);
  }, [browserEntities]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      const command = resolveKeyboardCommand(event);
      if (command === undefined) return;
      const activeState = explorerStore.getState();
      const modalOpen = activeState.paletteScope !== undefined
        || ['settings', 'source', 'keyboard-reference'].includes(activeState.activeMenuId ?? '');
      if (modalOpen && command !== 'escape') return;
      event.preventDefault();
      switch (command) {
        case 'open-global-search': explorerStore.openPalette('global'); break;
        case 'open-mode-search': explorerStore.openPalette('active'); break;
        case 'mode-galaxy': explorerStore.setMode('galaxy'); break;
        case 'mode-blueprint': explorerStore.setMode('blueprint'); break;
        case 'navigate-back': explorerStore.goBack(); break;
        case 'navigate-forward': explorerStore.goForward(); break;
        case 'move-previous': moveSelection(-1); break;
        case 'move-next': moveSelection(1); break;
        case 'activate': {
          const selected = explorerStore.getState().selectedEntityId;
          explorerStore.select(selected ?? browserEntities[0]?.id);
          break;
        }
        case 'open-github': {
          const selected = entityById.get(explorerStore.getState().selectedEntityId ?? '');
          if (selected?.url !== undefined) void window.desktopApi.openGithub(selected.url);
          break;
        }
        case 'focus-selection': {
          const selected = explorerStore.getState().selectedEntityId;
          if (selected !== undefined) {
            explorerStore.setFocusDepth(2);
            void graphViewRef.current?.focusEntity(selected);
          }
          break;
        }
        case 'escape': {
          // Same layering pattern as the store's own escape(): query highlight
          // clears only when no menu/palette/focus/temporary-reveal consumed it.
          const escapeResult = explorerStore.escape();
          if (escapeResult === undefined) setQueryHighlight(null);
          break;
        }
        case 'zoom-in': void graphViewRef.current?.zoomBy(1.2); break;
        case 'zoom-out': void graphViewRef.current?.zoomBy(1 / 1.2); break;
        case 'zoom-reset': void graphViewRef.current?.reset(); break;
        case 'open-keyboard-reference': explorerStore.openMenu('keyboard-reference'); break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [browserEntities, entityById, moveSelection]);

  const selectEntity = (entity: Entity) => {
    explorerStore.select(entity.id);
  };

  const scopeEntity = (entity: Entity) => {
    explorerStore.setStructuralScope(scopeForEntity(entity));
    explorerStore.select(entity.id);
    // Repository scope is an Orbit focus — System Map overview has no repo cards.
    if (entity.type === 'repository') explorerStore.setMode('galaxy');
  };

  const openPalette = (scope: 'global' | 'active' = 'global') => {
    explorerStore.setQuery('');
    explorerStore.openPalette(scope);
  };

  const closePalette = () => {
    explorerStore.closePalette();
    explorerStore.setQuery('');
    setQueryNotice(null);
    setCycleAnalysis(null);
  };

  const runPaletteQuery = (input: string) => {
    const mapping = mapQueryOutcomeToHighlight(runQuery(graph, input), {
      // Notice copy speaks in entity labels (a.ts → b.ts), never raw ids.
      resolveLabel: (entityId) => entityById.get(entityId)?.label,
    });
    if (mapping.status === 'apply') {
      setQueryHighlight(mapping.highlight);
      setQueryNotice(mapping.notice ?? null);
      setCycleAnalysis(null);
      // A mapping carrying a notice (surprises stats) keeps the palette open
      // so the stats stay visible; plain highlights close it as before.
      if (mapping.notice === undefined) closePalette();
      return;
    }
    if (mapping.status === 'cycles') {
      // Cycle outcomes render as a pickable list inside the palette, exactly
      // like the ambiguous-candidate list; a pick applies the highlight.
      setCycleAnalysis(mapping.analysis);
      setQueryNotice(null);
      return;
    }
    setCycleAnalysis(null);
    // Failures stay in the palette as hint text — never an alert. Ambiguous
    // outcomes are already listed live via the preview.
    setQueryNotice(mapping.status === 'candidates'
      ? 'Choose a candidate to run the query.'
      : mapping.message);
  };

  const runPaletteCycle = (cycle: ImportCycle) => {
    setQueryHighlight(mapCycleToHighlight(cycle));
    closePalette();
  };

  const chooseSearchResult = (result: SearchResult) => {
    explorerStore.select(result.entity.id);
    if (result.outsideActiveFilters) explorerStore.revealTemporarily(result.entity.id);
    closePalette();
  };

  const openMenuFromPalette = (menuId: string) => {
    explorerStore.closePalette();
    explorerStore.setQuery('');
    explorerStore.openMenu(menuId);
  };

  const runAction = (action: ExplorerAction) => {
    const entity = action.entityId === undefined ? undefined : entityById.get(action.entityId);
    switch (action.id) {
      case 'overview':
        if (ownerEntity !== undefined) explorerStore.showOverview(ownerEntity.id);
        closePalette();
        break;
      case 'view-galaxy':
      case 'view-blueprint':
        explorerStore.setMode(action.id.replace('view-', '') as ProductLayoutName);
        closePalette();
        break;
      case 'open-global-search':
        openPalette('global');
        break;
      case 'open-mode-search':
        openPalette('active');
        break;
      case 'open-keyboard-reference':
        openMenuFromPalette('keyboard-reference');
        break;
      case 'open-source-status':
        openMenuFromPalette('source');
        break;
      case 'open-settings':
        openMenuFromPalette('settings');
        break;
      case 'save-pin':
      case 'remove-pin':
        if (entity !== undefined) explorerStore.toggleSavedPin(entity.id);
        closePalette();
        break;
      case 'pin-inspector':
        if (entity !== undefined) explorerStore.pinInspector(entity.id);
        closePalette();
        break;
      case 'follow-inspector':
        explorerStore.followInspector();
        closePalette();
        break;
      case 'focus':
        explorerStore.setFocusDepth(2);
        closePalette();
        break;
      case 'show-all':
        explorerStore.showAll();
        closePalette();
        break;
      case 'reveal-in-navigation':
        if (entity !== undefined) {
          const anchor = entity.type === 'domain' || entity.type === 'repository'
            ? entity
            : entityById.get(entity.repositoryId ?? entity.domainId ?? '');
          if (anchor !== undefined) scopeEntity(anchor);
        }
        closePalette();
        break;
      case 'clear-temporary-reveal':
        explorerStore.clearTemporaryReveal();
        closePalette();
        break;
      case 'copy-url':
      case 'copy-sha':
      case 'copy-path': {
        const value = action.id === 'copy-url' ? entity?.url : action.id === 'copy-sha' ? entity?.sha : entity?.path;
        if (value !== undefined) void navigator.clipboard.writeText(value);
        closePalette();
        break;
      }
      case 'reset-bundled':
        resetBundled();
        closePalette();
        break;
      case 'import-graphify':
        importGraphify();
        closePalette();
        break;
      case 'reimport-graphify':
        reimportGraphify();
        closePalette();
        break;
      case 'export-graph-repo':
        exportGraphRepo();
        closePalette();
        break;
      case 'open-github':
        if (entity?.url !== undefined) void window.desktopApi.openGithub(entity.url);
        closePalette();
        break;
    }
  };

  const filteredLabels = filterLabels(entityById, state);
  const modeView = state.mode === 'galaxy' ? (
    <GalaxyView
      snapshot={snapshot}
      state={state}
      snapshotGeneration={snapshotGeneration}
      effectsQuality={state.effectsQuality}
      reducedMotion={effectiveReducedMotion}
      ariaLabel={state.temporaryRevealEntityId !== undefined
        && state.temporaryRevealEntityId === state.selectedEntityId
        ? 'GitHub memory Orbit Map; temporarily revealing selected entity'
        : 'GitHub memory Orbit Map'}
      onSelectEntity={(entityId) => {
        explorerStore.select(entityId);
        // Click on the empty stage clears the query highlight, mirroring how
        // it clears the selection.
        if (entityId === undefined) setQueryHighlight(null);
      }}
      onHoverEntity={(entityId) => explorerStore.hover(entityId)}
      onCameraRatioChange={setCameraRatio}
      onReady={handleGraphReady}
      onRendererReady={handleRendererReady}
      onTransitionStart={handleTransitionStart}
      onLayoutSettled={handleLayoutSettled}
      onEffectsDiagnostics={handleEffectsDiagnostics}
      onProjectionFailure={handleProjectionFailure}
      onProjectionRecovered={handleProjectionRecovered}
      projectionRetryEpoch={projectionRetryEpoch}
      queryHighlight={queryHighlight}
    />
  ) : (
    <BlueprintView
      snapshot={snapshot}
      graph={graph}
      layouts={layouts}
      store={explorerStore}
      snapshotGeneration={snapshotGeneration}
      effectsQuality={state.effectsQuality}
      reducedMotion={effectiveReducedMotion}
      initialCameraState={systemMapCameraStateRef.current}
      onReady={handleGraphReady}
      onRendererReady={handleRendererReady}
    />
  );

  return (
    <div
      className="app-root"
      data-testid="github-memory-explorer"
      data-mode={state.mode}
      data-selected-entity={state.selectedEntityId ?? ''}
      data-temporary-reveal={state.temporaryRevealEntityId ?? ''}
      data-structural-scope={state.structuralScope === undefined ? '' : `${state.structuralScope.kind}:${state.structuralScope.id}`}
      data-effects-preference={state.effectsQuality}
      data-effects-tier={effectsDiagnostics.tier}
      data-effects-status={effectsDiagnostics.status}
      data-effects-motion-state={effectsDiagnostics.motionState}
      data-effects-active-rafs={String(effectsDiagnostics.activeRafCount)}
      data-effects-fields={String(effectsDiagnostics.fieldCount)}
      data-effects-streams={String(effectsDiagnostics.streamCount)}
      data-effects-ambient={String(effectsDiagnostics.ambientSpriteCount)}
      data-effects-bursts={String(effectsDiagnostics.burstCount)}
      data-effects-errors={String(effectsDiagnostics.errorCount)}
      data-effects-max-coordinate-drift={effectsDiagnostics.maxCoordinateDriftCssPx.toFixed(3)}
      data-reduced-motion={effectiveReducedMotion ? 'true' : 'false'}
      data-reduced-motion-source={osReducedMotion ? 'os' : state.reducedMotion ? 'app' : 'none'}
      data-focus-depth={String(state.focusDepth)}
      data-query-highlight={queryHighlight?.kind ?? ''}
      data-snapshot-interactive={snapshotInteractive || undefined}
      data-graph-renderer-ready={graphRendererReadyMode === state.mode ? state.mode : undefined}
      data-graph-layout-settled={graphLayoutSettledMode === state.mode ? state.mode : undefined}
      data-mode-transition={modeTransitionStatus}
      data-projection-recovery-kind={projectionRecovery.kind}
    >
      <output aria-live="polite" data-live-region="selection" style={visuallyHiddenStyle}>
        {state.selectedEntityId === undefined ? 'No entity selected' : `Selected ${entityById.get(state.selectedEntityId)?.label ?? 'entity unavailable'}`}
      </output>
      <output aria-live="polite" data-live-region="mode" style={visuallyHiddenStyle}>{modeLabels[state.mode]} mode</output>
      <output aria-live="polite" data-live-region="coverage" style={visuallyHiddenStyle}>{coverageLabel}</output>
      <output aria-live="polite" data-live-region="refresh" style={visuallyHiddenStyle}>
        {refreshProgress === undefined ? refreshStatus : `${refreshProgress.stage} ${refreshProgress.completed} of ${refreshProgress.total}`}
      </output>
      <AppShell
        leftWidth={state.panelWidths.left}
        rightWidth={state.panelWidths.right}
        leftCollapsed={state.collapsedPanels.left}
        rightCollapsed={state.collapsedPanels.right}
        density={state.density}
        reducedMotion={effectiveReducedMotion}
        titlebar={(
          <AppTitlebar
            owner={snapshot.owner}
            generatedAt={snapshot.generatedAt}
            coverageLabel={coverageLabel}
            onOpenSourceStatus={() => explorerStore.openMenu('source')}
          />
        )}
        commandBar={(
          <CommandBar
            mode={state.mode}
            scopeLabel={currentScopeLabel}
            isFiltered={isFiltered}
            onOpenPalette={() => openPalette('global')}
            onModeChange={(mode) => explorerStore.setMode(mode)}
            onOpenSourceStatus={() => explorerStore.openMenu('source')}
          />
        )}
        leftNav={(
          <LeftNav
            domains={domains}
            repositories={repositories}
            pinned={pinned}
            recent={recent}
            sourceRetrieval={sourceRetrieval}
            activeScope={state.structuralScope}
            collapsed={state.collapsedPanels.left}
            onOverview={() => {
              if (ownerEntity !== undefined) explorerStore.showOverview(ownerEntity.id);
            }}
            onScopeEntity={scopeEntity}
            onSelectEntity={selectEntity}
            onOpenSourceStatus={() => explorerStore.openMenu('source')}
            onOpenSettings={() => explorerStore.openMenu('settings')}
          />
        )}
        center={!hasValidProjection || projectionRecovery.kind === 'empty' ? (
          <ProductState
            kind="empty"
            onReset={resetBundled}
            onRefresh={() => { refreshSnapshot(); }}
          />
        ) : visibleEntities.length === 0 && isFiltered ? (
          <ProductState
            kind="filtered-empty"
            total={snapshot.entities.length}
            filters={filteredLabels}
            onClearFilters={() => {
              explorerStore.clearFilters();
              explorerStore.setStructuralScope(undefined);
            }}
          />
        ) : <div data-layout-mode={state.mode} style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}>{modeView}</div>}
        inspector={(
          <Inspector
            entity={inspectorEntity}
            repositoryLabel={repositoryLabel}
            links={selectedLinks}
            history={selectedActivity}
            activeTab={currentInspectorTab(state.activeMenuId)}
            saved={inspectorEntity !== undefined && state.savedPinIds.includes(inspectorEntity.id)}
            inspectorMode={state.inspectorMode}
            collapsed={state.collapsedPanels.right}
            onTabChange={(tab) => tab === 'details' ? explorerStore.closeMenu() : explorerStore.openMenu(`inspector-${tab}`)}
            onToggleSaved={() => {
              if (inspectorEntity !== undefined) explorerStore.toggleSavedPin(inspectorEntity.id);
            }}
            onToggleInspectorMode={() => state.inspectorMode === 'pinned'
              ? explorerStore.followInspector()
              : explorerStore.pinInspector()}
            onSelectEntity={selectEntity}
            onExpand={() => explorerStore.setPanelCollapsed('right', false)}
          />
        )}
        statusBar={(
          <StatusBar
            sourceLabel={sourceLabel}
            coverageLabel={coverageLabel}
            generatedAt={snapshot.generatedAt}
            visibleEntities={visibleEntities.length}
            totalEntities={snapshot.entities.length}
            relationshipCount={snapshot.relationships.length}
            onOpenKeyboardReference={() => explorerStore.openMenu('keyboard-reference')}
          />
        )}
        graphControls={(
          <div style={{ display: 'grid', justifyItems: 'end', gap: '8px' }}>
            <div className="graph-controls snapshot-controls" role="group" aria-label="Snapshot controls">
              <button className="control" type="button" aria-label="Refresh snapshot" onClick={() => { refreshSnapshot(); }} disabled={busy}>Refresh</button>
              {refreshing ? <button className="control" type="button" aria-label="Cancel refresh" onClick={cancelRefresh}>Cancel</button> : null}
              {projectionRecovery.kind === 'recoverable-error' ? (
                <button className="control" type="button" aria-label="Retry projection" onClick={retryProjection} disabled={busy}>Retry map</button>
              ) : null}
              {/* Full status text stays one hover away (native title); CSS clamps to two lines. */}
              <output className="zoom-label" aria-label="Refresh status" title={refreshStatus}>{refreshStatus}</output>
            </div>
            <GraphControls
              zoomLabel={`${Math.round(100 / cameraRatio)}%`}
              canZoomIn={graphReady && hasValidProjection}
              canZoomOut={graphReady && hasValidProjection}
              onZoomIn={() => { void graphViewRef.current?.zoomBy(1.2); }}
              onZoomOut={() => { void graphViewRef.current?.zoomBy(1 / 1.2); }}
              onFit={() => { void graphViewRef.current?.fit(); }}
            />
            <NodeBrowser
              entities={browserEntities}
              selectedEntityId={state.selectedEntityId}
              onSelectEntity={(entityId) => explorerStore.select(entityId)}
              onHoverEntity={(entityId) => explorerStore.hover(entityId)}
            />
          </div>
        )}
      />

      <CommandPalette
        open={state.paletteScope !== undefined}
        scope={state.paletteScope ?? 'global'}
        query={state.query}
        results={searchResults}
        actions={supportedActions}
        expertCommands={state.expertCommands}
        queryPreview={queryPreview}
        queryNotice={queryNotice}
        queryCycles={cycleAnalysis}
        onQueryChange={(query) => {
          explorerStore.setQuery(query);
          setQueryNotice(null);
          setCycleAnalysis(null);
        }}
        onSelectResult={chooseSearchResult}
        onAction={runAction}
        onRunQuery={runPaletteQuery}
        onSelectCycle={runPaletteCycle}
        onClose={closePalette}
      />

      <SettingsDialog
        open={state.activeMenuId === 'settings'}
        owner={snapshot.owner}
        sourceLabel={sourceLabel}
        generatedAt={snapshot.generatedAt}
        coverageLabel={coverageLabel}
        density={state.density}
        effectsQuality={state.effectsQuality}
        reducedMotion={state.reducedMotion}
        systemReducedMotion={osReducedMotion}
        collapsedPanels={state.collapsedPanels}
        expertCommands={state.expertCommands}
        onDensityChange={(density) => explorerStore.setDensity(density)}
        onEffectsQualityChange={(preference) => explorerStore.setEffectsQuality(preference)}
        onReducedMotionChange={(reduced) => explorerStore.setReducedMotion(reduced)}
        onPanelCollapsedChange={(panel, collapsed) => explorerStore.setPanelCollapsed(panel, collapsed)}
        onExpertCommandsChange={(enabled) => explorerStore.setExpertCommands(enabled)}
        onClose={() => explorerStore.closeMenu()}
      />

      {state.activeMenuId === 'source' ? (
        <SourceRecoveryDialog
          owner={snapshot.owner}
          sourceLabel={sourceLabel}
          generatedAt={snapshot.generatedAt}
          refreshStatus={refreshStatus}
          refreshing={refreshing}
          busy={busy}
          onRefresh={refreshSnapshot}
          onCancel={cancelRefresh}
          onRestorePrevious={restorePrevious}
          onResetBundled={resetBundled}
          onImportGraphify={importGraphify}
          onClose={() => explorerStore.closeMenu()}
        />
      ) : null}

      {state.activeMenuId === 'keyboard-reference' ? (
        <KeyboardReference onClose={() => explorerStore.closeMenu()} />
      ) : null}
    </div>
  );
}
