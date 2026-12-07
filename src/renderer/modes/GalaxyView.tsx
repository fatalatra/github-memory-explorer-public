import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type { ExplorerState, LayoutName, SnapshotV2 } from '../../shared/contracts';
import type { EffectsDiagnostics } from '../effects';
import { createGraph } from '../graph/create-graph';
import { communityColor, resolveCommunityLegend } from '../graph/community-colors';
import { SynchronousProjectionWorker } from '../graph/community-worker';
import { ProjectionWorkerClient } from '../graph/projection-worker';
import type { ProjectionWorkerResult } from '../graph/render-projection';
import type {
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
} from '../graph/graph-view';
import { LayoutRegistry } from '../graph/layout-registry';
import { resolveSemanticTier, type SemanticTier } from '../graph/semantic-lod';
import { requestedE2eRecoveryScenario } from '../app/e2e-recovery-scenario';
import { SigmaGraphView } from '../graph/SigmaGraphView';
import type { QueryHighlight } from '../graph/query-highlight';
import { CommunityLegend } from './community-legend';
import { materializeOrbit, orbitMaterializationKey } from './orbit-materialization';

export { createOrbitCameraPublisher } from './orbit-camera-publisher';
export type { OrbitCameraPublisher, OrbitCameraTierRef } from './orbit-camera-publisher';

export interface GalaxyViewProps {
  readonly snapshot: SnapshotV2;
  readonly state: ExplorerState;
  readonly snapshotGeneration: number;
  readonly effectsQuality: ExplorerState['effectsQuality'];
  readonly reducedMotion: boolean;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly onSelectEntity?: (id: string | undefined) => void;
  readonly onHoverEntity?: (id: string | undefined) => void;
  readonly onCameraRatioChange?: (ratio: number) => void;
  readonly onReady?: (view: GraphView | null) => void;
  readonly onRendererReady?: (layout: LayoutName) => void;
  readonly onTransitionStart?: (boundary: LayoutTransitionBoundary) => void;
  readonly onLayoutSettled?: (boundary: LayoutSettledBoundary) => void;
  readonly onEffectsDiagnostics?: (value: EffectsDiagnostics) => void;
  readonly onProjectionFailure?: (error: unknown) => void;
  readonly onProjectionRecovered?: () => void;
  readonly projectionRetryEpoch?: number;
  readonly queryHighlight?: QueryHighlight | null;
}

export function GalaxyView({
  snapshot,
  state,
  snapshotGeneration,
  effectsQuality,
  reducedMotion,
  className,
  ariaLabel = 'GitHub memory Orbit Map',
  onSelectEntity,
  onHoverEntity,
  onCameraRatioChange,
  onReady,
  onRendererReady,
  onTransitionStart,
  onLayoutSettled,
  onEffectsDiagnostics,
  onProjectionFailure,
  onProjectionRecovered,
  projectionRetryEpoch = 0,
  queryHighlight = null,
}: GalaxyViewProps): ReactElement {
  const [tier, setTier] = useState<SemanticTier>('overview');
  const semanticTierRef = useRef<SemanticTier>('overview');
  const graph = useMemo(() => createGraph(snapshot), [snapshot]);
  const layouts = useMemo(
    () => new LayoutRegistry(snapshot.layouts, graph.nodes()),
    [graph, snapshot],
  );
  const lastModelRef = useRef<ReturnType<typeof materializeOrbit> | undefined>(undefined);
  const [forcedFailureEpoch, setForcedFailureEpoch] = useState<number | undefined>(undefined);
  const injectOneTimeProjectionFailure = useMemo(
    () => requestedE2eRecoveryScenario() === 'projection-failure-once',
    [],
  );
  useEffect(() => {
    if (injectOneTimeProjectionFailure) setForcedFailureEpoch(projectionRetryEpoch);
  }, [injectOneTimeProjectionFailure]);
  const materializationKey = orbitMaterializationKey(state);
  const stateRef = useRef(state);
  stateRef.current = state;
  const modelAttempt = useMemo(() => {
    try {
      if (forcedFailureEpoch === projectionRetryEpoch) {
        throw new Error('E2E projection worker failure');
      }
      const queryRevealIds = queryHighlight === null ? undefined : queryHighlight.nodeIds;
      return { model: materializeOrbit(snapshot, stateRef.current, tier, undefined, undefined, queryRevealIds) };
    } catch (error) {
      return { error };
    }
  }, [snapshot, materializationKey, tier, forcedFailureEpoch, projectionRetryEpoch, queryHighlight]);
  if (modelAttempt.model !== undefined) lastModelRef.current = modelAttempt.model;
  const model = modelAttempt.model ?? lastModelRef.current;
  useEffect(() => {
    if (modelAttempt.error !== undefined) onProjectionFailure?.(modelAttempt.error);
  }, [modelAttempt, onProjectionFailure]);
  useEffect(() => {
    if (modelAttempt.model !== undefined) onProjectionRecovered?.();
  }, [modelAttempt, onProjectionRecovered]);

  const visibleNodeIds = useMemo(
    () => new Set(model?.nodeIds ?? []),
    [model],
  );
  const visibleEdgeIds = useMemo(
    () => new Set(model?.edgeIds ?? []),
    [model],
  );
  const prioritizedEdgeIds = useMemo(
    () => model === undefined ? [] : [...model.structuralEdgeIds],
    [model],
  );

  // Community projection (P2.1 visual): the projection worker owns the Louvain
  // compute; ProjectionWorkerClient drops stale revisions in flight, and the
  // result is only applied while its client is still the current one, so a
  // superseded snapshot can never tint the fresh graph. Community coloring
  // activates only when the result carries communityInfo; before the first
  // result lands (or if metadata is absent) colors stay legacy byte-identical.
  const communityClient = useMemo(
    () => new ProjectionWorkerClient(new SynchronousProjectionWorker(graph)),
    [graph],
  );
  const [communityDelivery, setCommunityDelivery] = useState<{
    readonly client: ProjectionWorkerClient;
    readonly result: ProjectionWorkerResult;
  } | null>(null);
  useEffect(() => {
    const unsubscribe = communityClient.subscribe((result) => {
      setCommunityDelivery({ client: communityClient, result });
    });
    communityClient.request({ revision: 1, kind: 'orbit-community', entityIds: [] });
    return unsubscribe;
  }, [communityClient]);
  const communityResult = communityDelivery?.client === communityClient
    ? communityDelivery.result
    : null;
  const communityColors = useMemo(() => {
    if (communityResult?.communityInfo === undefined) return null;
    const tints = new Map<string, string>();
    for (const [nodeId, communityId] of Object.entries(communityResult.communities)) {
      tints.set(nodeId, communityColor(communityId));
    }
    return tints.size === 0 ? null : tints;
  }, [communityResult]);
  const communityLegendEntries = useMemo(
    () => (communityResult?.communityInfo === undefined
      ? []
      : resolveCommunityLegend(communityResult.communityInfo)),
    [communityResult],
  );
  const handleCameraRatioChange = useCallback((nextRatio: number) => {
    if (!Number.isFinite(nextRatio) || nextRatio <= 0) return;
    const scale = 1 / nextRatio;
    const nextTier = resolveSemanticTier(scale, semanticTierRef.current);
    if (nextTier !== semanticTierRef.current) {
      semanticTierRef.current = nextTier;
      setTier(nextTier);
    }
    onCameraRatioChange?.(nextRatio);
  }, [onCameraRatioChange]);

  if (model === undefined) {
    return <section className={className} aria-label="Orbit Map unavailable" data-projection-empty="true" />;
  }

  return (
    <div className="galaxy-view-frame">
      <SigmaGraphView
        graph={graph}
        layouts={layouts}
        layout="galaxy"
        visibleNodeIds={visibleNodeIds}
        visibleEdgeIds={visibleEdgeIds}
        selectedEntityId={state.selectedEntityId}
        hoveredEntityId={state.hoveredEntityId}
        prioritizedLabelIds={model.labelIds}
        snapshotGeneration={snapshotGeneration}
        effectsQuality={effectsQuality}
        reducedMotion={reducedMotion}
        prioritizedEdgeIds={prioritizedEdgeIds}
        queryHighlight={queryHighlight}
        communityColors={communityColors}
        className={className}
        ariaLabel={ariaLabel}
        onSelectEntity={onSelectEntity}
        onHoverEntity={onHoverEntity}
        onCameraRatioChange={handleCameraRatioChange}
        onReady={onReady}
        onRendererReady={onRendererReady}
        onTransitionStart={onTransitionStart}
        onLayoutSettled={onLayoutSettled}
        onEffectsDiagnostics={onEffectsDiagnostics}
      />
      <CommunityLegend entries={communityLegendEntries} />
    </div>
  );
}
