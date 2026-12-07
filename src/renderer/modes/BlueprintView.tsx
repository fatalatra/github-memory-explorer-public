import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import type { LayoutName, SnapshotV2 } from '../../shared/contracts';
import type { ExplorerStore } from '../app/explorer-store';
import type { GraphView } from '../graph/graph-view';
import type { MemoryGraph } from '../graph/create-graph';
import type { LayoutRegistry } from '../graph/layout-registry';
import { SystemMapDiagram } from './SystemMapDiagram';
import { computeSystemMapLayout, resolveSystemMapDetailLevel, type SystemMapDetailLevel } from './system-map-layout';
import { createSystemMapModel } from './system-map-model';
import styles from './BlueprintView.module.css';

export interface BlueprintViewProps {
  readonly snapshot: SnapshotV2;
  readonly graph: MemoryGraph;
  readonly layouts: LayoutRegistry;
  readonly store: ExplorerStore;
  readonly snapshotGeneration: number;
  readonly effectsQuality: string;
  readonly reducedMotion: boolean;
  readonly className?: string;
  readonly initialCameraState?: { scale: number };
  readonly onReady?: (view: GraphView | null) => void;
  readonly onRendererReady?: (layout: LayoutName) => void;
}

export function BlueprintView({
  snapshot,
  store,
  snapshotGeneration,
  className,
  onReady,
  onRendererReady,
}: BlueprintViewProps): ReactElement {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const previousLayoutRef = useRef<ReturnType<typeof computeSystemMapLayout> | undefined>(undefined);

  // Hover must not rebuild geometry. Layout depends only on structural scope /
  // selection / filters — pointer motion stays a local diagram concern.
  const structuralState = useMemo(() => ({
    selectedEntityId: state.selectedEntityId,
    hoveredEntityId: undefined as string | undefined,
    savedPinIds: state.savedPinIds,
    temporaryRevealEntityId: state.temporaryRevealEntityId,
    filters: state.filters,
    structuralScope: state.structuralScope,
  }), [
    state.selectedEntityId,
    state.savedPinIds,
    state.temporaryRevealEntityId,
    state.filters,
    state.structuralScope,
  ]);

  const focusSectorId = state.structuralScope?.kind === 'domain'
    || state.structuralScope?.kind === 'repository'
    ? state.structuralScope.id
    : undefined;
  const scopedRepositoryId = state.structuralScope?.kind === 'repository'
    ? state.structuralScope.id
    : undefined;

  const model = useMemo(
    () => createSystemMapModel(snapshot, structuralState),
    [snapshot, structuralState],
  );

  const selectedKind = model.nodes.find((node) => node.id === state.selectedEntityId)?.kind;
  const detailLevel: SystemMapDetailLevel = useMemo(
    () => resolveSystemMapDetailLevel({
      structuralScope: state.structuralScope,
      selectedKind,
    }),
    [state.structuralScope, selectedKind],
  );

  const layout = useMemo(() => {
    const next = computeSystemMapLayout(model, previousLayoutRef.current, {
      focusSectorId,
      detailLevel,
      scopedRepositoryId,
    });
    previousLayoutRef.current = next;
    return next;
  }, [model, focusSectorId, detailLevel, scopedRepositoryId]);

  useEffect(() => {
    onReady?.(null);
    onRendererReady?.('blueprint');
  }, [onReady, onRendererReady, snapshotGeneration]);

  const classes = [styles.root, className].filter(Boolean).join(' ');

  return (
    <section
      className={classes}
      aria-label="System Map structural view"
      data-system-map-view="true"
      data-blueprint-view="true"
      data-edge-emphasis={state.selectedEntityId === undefined ? 'neutral' : 'selection'}
    >
      <div className={styles.topology} aria-label="System Map relationship topology">
        <SystemMapDiagram
          model={model}
          layout={layout}
          detailLevel={detailLevel}
          store={store}
        />
      </div>
    </section>
  );
}
