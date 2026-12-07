import { useEffect, useRef, type ReactElement } from 'react';
import type {
  EffectsQualityPreference,
  LayoutName,
  ProductLayoutName,
} from '../../shared/contracts';
import {
  EMPTY_EFFECTS_TEMPORAL_STATE,
  type EffectsDiagnostics,
  type EffectsTemporalState,
} from '../effects';
import '../styles/graph.css';
import { setAmbientCommunityColors, setAmbientQueryHighlight } from './appearance-reducers';
import type { MemoryGraph } from './create-graph';
import type {
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
  PrioritizedLabelIds,
} from './graph-view';
import { LayoutRegistry } from './layout-registry';
import type { QueryHighlight } from './query-highlight';
import {
  SigmaGraphController,
  type SigmaEventBridge,
} from './sigma-graph-view';

export {
  createAppearanceReducers,
  resolveNodeAppearanceState,
} from './appearance-reducers';
export type {
  AppearanceReducers,
  AppearanceState,
} from './appearance-reducers';
export type {
  GraphInteractionState,
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
  PrioritizedLabelIds,
} from './graph-view';
export {
  SigmaGraphController,
  STORED_LAYOUT_TRANSITION_MS,
} from './sigma-graph-view';
export type {
  AnimationScheduler,
  SigmaEventBridge,
  SigmaGraphViewDependencies,
  SigmaRendererFactory,
  SigmaRendererPort,
  SigmaRendererSettings,
} from './sigma-graph-view';

export interface SigmaGraphViewProps extends SigmaEventBridge {
  readonly graph: MemoryGraph;
  readonly layouts: LayoutRegistry;
  readonly layout: ProductLayoutName;
  readonly visibleNodeIds: ReadonlySet<string>;
  readonly visibleEdgeIds?: ReadonlySet<string>;
  readonly selectedEntityId?: string;
  readonly hoveredEntityId?: string;
  readonly prioritizedLabelIds?: PrioritizedLabelIds;
  readonly reducedMotion?: boolean;
  readonly snapshotGeneration: number;
  readonly effectsQuality: EffectsQualityPreference;
  readonly prioritizedEdgeIds?: readonly string[];
  readonly queryHighlight?: QueryHighlight | null;
  /** Neutral-state node tints keyed by node id; null/absent keeps legacy colors. */
  readonly communityColors?: ReadonlyMap<string, string> | null;
  readonly temporal?: EffectsTemporalState;
  readonly onEffectsDiagnostics?: (value: EffectsDiagnostics) => void;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly onReady?: (view: GraphView | null) => void;
  readonly onRendererReady?: (layout: LayoutName) => void;
  readonly onTransitionStart?: (boundary: LayoutTransitionBoundary) => void;
  readonly onLayoutSettled?: (boundary: LayoutSettledBoundary) => void;
}

type SigmaGraphViewComponentProps = Omit<SigmaGraphViewProps, 'snapshotGeneration' | 'effectsQuality'>
  & Partial<Pick<SigmaGraphViewProps, 'snapshotGeneration' | 'effectsQuality'>>;

export function SigmaGraphView({
  graph,
  layouts,
  layout,
  visibleNodeIds,
  visibleEdgeIds,
  selectedEntityId,
  hoveredEntityId,
  prioritizedLabelIds,
  reducedMotion = false,
  snapshotGeneration = 0,
  effectsQuality = 'auto',
  prioritizedEdgeIds,
  queryHighlight = null,
  communityColors = null,
  temporal,
  onEffectsDiagnostics,
  className,
  ariaLabel = 'GitHub memory graph',
  onSelectEntity,
  onHoverEntity,
  onCameraRatioChange,
  onReady,
  onRendererReady,
  onTransitionStart,
  onLayoutSettled,
}: SigmaGraphViewComponentProps): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<InstanceType<typeof SigmaGraphController> | null>(null);
  const effectsDiagnosticsRef = useRef(onEffectsDiagnostics);
  effectsDiagnosticsRef.current = onEffectsDiagnostics;
  const lifecycleRef = useRef({ onRendererReady, onTransitionStart, onLayoutSettled, layout });
  lifecycleRef.current = { onRendererReady, onTransitionStart, onLayoutSettled, layout };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const controller = new SigmaGraphController(graph, layouts, {}, {
      onEffectsDiagnostics: (value) => effectsDiagnosticsRef.current?.(value),
      visualMode: layout,
    });
    controller.mount(container);
    controllerRef.current = controller;
    return () => {
      if (controllerRef.current === controller) controllerRef.current = null;
      controller.destroy();
    };
  }, [graph, layouts, layout]);

  useEffect(() => {
    controllerRef.current?.setCallbacks({
      onSelectEntity,
      onHoverEntity,
      onCameraRatioChange,
    });
  }, [graph, layouts, onSelectEntity, onHoverEntity, onCameraRatioChange]);

  useEffect(() => {
    controllerRef.current?.setVisibility(visibleNodeIds, visibleEdgeIds);
  }, [graph, layouts, visibleNodeIds, visibleEdgeIds]);

  useEffect(() => {
    controllerRef.current?.setInteraction({ selectedEntityId, hoveredEntityId });
  }, [graph, layouts, selectedEntityId, hoveredEntityId]);

  useEffect(() => {
    // Query-highlight/community bridge: the controller builds reducers
    // internally, so both ambient values are published before
    // setPrioritizedLabels (which always rebuilds reducers) forces the
    // refresh. Order matters: ambient first.
    setAmbientQueryHighlight(queryHighlight);
    setAmbientCommunityColors(communityColors);
    controllerRef.current?.setPrioritizedLabels(prioritizedLabelIds);
  }, [graph, layouts, prioritizedLabelIds, queryHighlight, communityColors]);

  useEffect(() => {
    controllerRef.current?.setEffectsState({
      snapshotGeneration,
      mode: layout,
      qualityPreference: effectsQuality,
      reducedMotion,
      prioritizedEdgeIds: prioritizedEdgeIds ?? EMPTY_EFFECT_IDS,
      temporal: temporal ?? EMPTY_EFFECTS_TEMPORAL_STATE,
    });
  }, [graph, layouts, snapshotGeneration, layout, effectsQuality, reducedMotion, prioritizedEdgeIds, temporal]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (controller === null) return undefined;
    const layoutSnapshot = layout;
    const callbacksSnapshot = lifecycleRef.current;
    let cancelled = false;
    void (async () => {
      const ready = await controller.rendererReady();
      if (cancelled || !ready || controllerRef.current !== controller) return;
      callbacksSnapshot.onRendererReady?.(layoutSnapshot);
      await controller.transitionTo(layoutSnapshot, reducedMotion, {
        onStart: (boundary) => {
          if (cancelled || controllerRef.current !== controller || boundary.layout !== layoutSnapshot) return;
          callbacksSnapshot.onTransitionStart?.(boundary);
        },
        onSettled: (boundary) => {
          if (cancelled || controllerRef.current !== controller || boundary.layout !== layoutSnapshot) return;
          callbacksSnapshot.onLayoutSettled?.(boundary);
        },
      });
    })().catch((error: unknown) => {
      console.error('Sigma lifecycle failed', error);
    });
    return () => { cancelled = true; };
  }, [graph, layouts, layout, reducedMotion]);

  useEffect(() => {
    onReady?.(controllerRef.current);
    return () => onReady?.(null);
  }, [onReady, graph, layouts]);

  const classes = ['github-memory-graph', className].filter(Boolean).join(' ');
  return (
    <div
      ref={containerRef}
      className={classes}
      data-graph-mode={layout}
      role="img"
      aria-label={ariaLabel}
    />
  );
}

const EMPTY_EFFECT_IDS: readonly string[] = Object.freeze([]);
