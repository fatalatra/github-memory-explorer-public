import type Sigma from 'sigma';
import type { CameraState, EdgeDisplayData, NodeDisplayData } from 'sigma/types';
import type { LayoutName, ProductLayoutName } from '../../shared/contracts';
import {
  createGraphEffectsRuntime,
  type EffectsDiagnostics,
  type GraphEffectsRuntimeFactory,
  type GraphEffectsRuntimePort,
  type GraphEffectsState,
} from '../effects';
import { effectsFrameScheduler } from '../effects/e2e-effects-clock';
import {
  createAppearanceReducers,
  createOrbitHitModel,
  type AppearanceReducers,
} from './appearance-reducers';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from './create-graph';
import { drawAtlasNodeHover, drawOrbitNodeHover } from './draw-atlas-node-hover';
import {
  drawViewportSafeNodeLabel,
  estimateGraphLabelWidth,
  selectGraphLabelIds,
  type GraphLabelCandidate,
  type GraphLabelNodeObstacle,
} from './label-policy';
import type {
  GraphEventBridge,
  GraphInteractionState,
  GraphView,
  LayoutSettledBoundary,
  LayoutTransitionBoundary,
  LayoutTransitionObserver,
  PrioritizedLabelIds,
} from './graph-view';
import type { HaloRendererPort } from './halo-layer';
import { LayoutRegistry } from './layout-registry';
import { toImmutableReadonlySet } from './neighborhood';
import {
  createOrbitPlanetLayer,
  type OrbitPlanetLayer,
} from './orbit-planet-layer';
import {
  ORBIT_VIEWPORT_ANCHOR_EDGE_LIMIT,
  ORBIT_VIEWPORT_ANCHOR_NODE_LIMIT,
  ORBIT_ZOOM_EDGE_GROWTH_EXPONENT,
  orbitZoomedScreenSize,
  resolveViewportAnchorActive,
  selectViewportAnchorEdges,
  selectViewportAnchorNodes,
  type ViewportAnchorCandidate,
  type ViewportAnchorEdge,
} from './orbit-zoom';

export const STORED_LAYOUT_TRANSITION_MS = 260;
const ORBIT_CAMERA_SETTLE_DELAY_MS = 96;

export type SigmaEventBridge = GraphEventBridge;

export interface SigmaRendererSettings {
  readonly [key: string]: unknown;
  readonly nodeReducer?: AppearanceReducers['nodeReducer'] | null;
  readonly edgeReducer?: AppearanceReducers['edgeReducer'] | null;
}

export interface SigmaCameraPort {
  readonly ratio: number;
  getBoundedRatio(ratio: number): number;
  animate(state: Partial<CameraState>, options?: { duration?: number }): Promise<void>;
  setState(state: Partial<CameraState>): unknown;
  on(event: 'updated', handler: (state: CameraState) => void): unknown;
  off(event: 'updated', handler: (state: CameraState) => void): unknown;
}

export interface SigmaRendererPort extends HaloRendererPort {
  setSettings(settings: Partial<SigmaRendererSettings>): unknown;
  refresh(): unknown;
  scheduleRefresh(): unknown;
  getCamera(): SigmaCameraPort;
  getNodeDisplayData(id: string): Pick<NodeDisplayData, 'x' | 'y'> | undefined;
  graphToViewport(point: { x: number; y: number }): { x: number; y: number };
  /**
   * Inverse leg used to aim the camera at a node (viewport px → camera-state
   * space). Optional so lightweight test doubles can skip it; the void-anchor
   * camera assist simply stays off when it is absent.
   */
  viewportToFramedGraph?(point: { x: number; y: number }): { x: number; y: number };
  scaleSize(value: number): number;
  kill(): void;
}

export type SigmaRendererFactory = (
  graph: MemoryGraph,
  container: HTMLElement,
  settings: SigmaRendererSettings,
) => SigmaRendererPort | Promise<SigmaRendererPort>;

export interface AnimationScheduler {
  now(): number;
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(id: number): void;
}

export interface SigmaGraphViewDependencies {
  readonly rendererFactory?: SigmaRendererFactory;
  readonly scheduler?: AnimationScheduler;
  readonly effectsRuntimeFactory?: GraphEffectsRuntimeFactory;
  readonly onEffectsDiagnostics?: (value: EffectsDiagnostics) => void;
  readonly visualMode?: ProductLayoutName;
}

type SigmaConstructor = typeof import('sigma').default;
type RealSigmaRenderer = Sigma<MemoryNodeAttributes, MemoryEdgeAttributes>;

const defaultRendererFactory: SigmaRendererFactory = async (graph, container, settings) => {
  const { default: Constructor } = await import('sigma');
  return new Constructor<MemoryNodeAttributes, MemoryEdgeAttributes>(
    graph,
    container,
    settings as never,
  ) as unknown as SigmaRendererPort;
};

function schedulerFrom(container: HTMLElement): AnimationScheduler | undefined {
  const view = container.ownerDocument.defaultView;
  if (!view) return undefined;
  return effectsFrameScheduler(view);
}

function easeInOutCubic(progress: number): number {
  return progress < 0.5
    ? 4 * progress * progress * progress
    : 1 - ((-2 * progress + 2) ** 3) / 2;
}

function readonlySetsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function graphInteractionsEqual(left: GraphInteractionState, right: GraphInteractionState): boolean {
  return left.selectedEntityId === right.selectedEntityId
    && left.hoveredEntityId === right.hoveredEntityId;
}

const DEFAULT_EFFECTS_STATE: GraphEffectsState = Object.freeze({
  snapshotGeneration: 0,
  mode: 'galaxy',
  qualityPreference: 'auto',
  reducedMotion: false,
  prioritizedEdgeIds: Object.freeze([]),
  temporal: Object.freeze({
    isPlaying: false,
    playbackRate: 1,
    activeEntityIds: Object.freeze([]),
    futureEntityIds: Object.freeze([]),
  }),
});

const LABEL_FONT_SIZE = 10;
const LABEL_RENDERED_SIZE_THRESHOLD = 12;
const LABEL_BUDGET_AREA = 36_000;
const EMPTY_ANCHOR_SET: ReadonlySet<string> = toImmutableReadonlySet([]);

/**
 * Overview screen-space caps (px) of the Dense Instrument discipline, so
 * fit()/zoom-out cannot inflate Cosmograph dots into planets. Past the
 * overview ratio the caps scale with `orbitZoomGrowth` (see orbit-zoom.ts),
 * letting zoomed-in nodes grow and unlock labels.
 */
function orbitScreenNodeCap(type: MemoryNodeAttributes['type']): number {
  if (type === 'owner') return 11;
  if (type === 'domain') return 9;
  if (type === 'repository') return 5.5;
  return 3.2;
}

function orbitScreenEdgeCap(): number {
  return 1.35;
}

function labelTypePriority(type: MemoryNodeAttributes['type']): number {
  if (type === 'owner') return 10_000;
  if (type === 'domain') return 20_000;
  if (type === 'repository') return 30_000;
  if (type === 'module' || type === 'artifact' || type === 'file') return 40_000;
  return 50_000;
}

function readonlySetsMatch(left: ReadonlySet<string> | undefined, right: ReadonlySet<string>): boolean {
  return left !== undefined && readonlySetsEqual(left, right);
}

export class SigmaGraphView implements GraphView {
  readonly #graph: MemoryGraph;
  readonly #layouts: LayoutRegistry;
  readonly #rendererFactory: SigmaRendererFactory;
  readonly #effectsRuntimeFactory: GraphEffectsRuntimeFactory;
  readonly #onEffectsDiagnostics: ((value: EffectsDiagnostics) => void) | undefined;
  readonly #injectedScheduler: AnimationScheduler | undefined;
  readonly #visualMode: ProductLayoutName | undefined;
  #scheduler: AnimationScheduler | undefined;
  #renderer: SigmaRendererPort | undefined;
  #rendererPromise: Promise<SigmaRendererPort | undefined> | undefined;
  #container: HTMLElement | undefined;
  #effectsRuntime: GraphEffectsRuntimePort | undefined;
  #orbitPlanetLayer: OrbitPlanetLayer | undefined;
  #document: Document | undefined;
  #visibleNodeIds: ReadonlySet<string>;
  #visibleEdgeIds: ReadonlySet<string>;
  #interaction: GraphInteractionState = Object.freeze({});
  #effectsState: GraphEffectsState = DEFAULT_EFFECTS_STATE;
  #prioritizedLabelIds: PrioritizedLabelIds | undefined;
  #allowedLabelIds: ReadonlySet<string> | undefined;
  #materializedNodeIds: ReadonlySet<string>;
  #materializedEdgeIds: ReadonlySet<string>;
  #anchorActive = false;
  #anchorNodeIds: ReadonlySet<string> = EMPTY_ANCHOR_SET;
  #anchorEdgeIds: ReadonlySet<string> = EMPTY_ANCHOR_SET;
  #callbacks: SigmaEventBridge = Object.freeze({});
  #reducedMotion = false;
  #animationFrame: number | undefined;
  #orbitCameraSettleTimer: ReturnType<typeof setTimeout> | undefined;
  #resolveTransition: (() => void) | undefined;
  #transitionGeneration = 0;
  #destroyed = false;

  constructor(
    graph: MemoryGraph,
    layouts: LayoutRegistry,
    callbacks: SigmaEventBridge = {},
    dependencies: SigmaGraphViewDependencies = {},
  ) {
    layouts.assertExactEntityIds(graph.nodes());
    this.#graph = graph;
    this.#layouts = layouts;
    this.#rendererFactory = dependencies.rendererFactory ?? defaultRendererFactory;
    this.#effectsRuntimeFactory = dependencies.effectsRuntimeFactory ?? createGraphEffectsRuntime;
    this.#onEffectsDiagnostics = dependencies.onEffectsDiagnostics;
    this.#injectedScheduler = dependencies.scheduler;
    this.#visualMode = dependencies.visualMode;
    this.#scheduler = dependencies.scheduler;
    this.#visibleNodeIds = toImmutableReadonlySet(graph.nodes());
    this.#visibleEdgeIds = toImmutableReadonlySet(graph.edges());
    this.#materializedNodeIds = this.#visibleNodeIds;
    this.#materializedEdgeIds = this.#visibleEdgeIds;
    this.setCallbacks(callbacks);
  }

  setCallbacks(callbacks: SigmaEventBridge): void {
    this.#callbacks = Object.freeze({ ...callbacks });
  }

  mount(container: HTMLElement): void {
    if (this.#destroyed) throw new Error('cannot mount a destroyed Sigma graph view');
    if (this.#container) {
      if (container === this.#container) return;
      throw new Error('Sigma graph view is already mounted');
    }
    this.#container = container;
    this.#scheduler = this.#injectedScheduler ?? schedulerFrom(container);
    const reducers = createAppearanceReducers(
      this.#graph,
      this.#visibleNodeIds,
      this.#interaction,
      this.#prioritizedLabelIds,
      undefined,
      this.#visibleEdgeIds,
    );
    const settings: SigmaRendererSettings = {
      defaultNodeColor: '#6cb6ff',
      defaultDrawNodeLabel: drawViewportSafeNodeLabel,
      defaultDrawNodeHover: this.#visualMode === 'galaxy' ? drawOrbitNodeHover : drawAtlasNodeHover,
      defaultEdgeColor: '#343a45',
      edgeReducer: reducers.edgeReducer,
      enableEdgeEvents: false,
      hideEdgesOnMove: this.#visualMode === 'galaxy',
      hideLabelsOnMove: this.#visualMode === 'galaxy',
      labelColor: { color: '#eef1f5' },
      labelDensity: 0.28,
      labelFont: '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif',
      labelRenderedSizeThreshold: LABEL_RENDERED_SIZE_THRESHOLD,
      labelSize: LABEL_FONT_SIZE,
      maxCameraRatio: 4,
      minCameraRatio: 0.055,
      nodeReducer: reducers.nodeReducer,
      renderEdgeLabels: false,
      renderLabels: true,
      stagePadding: 40,
      zIndex: true,
    };
    const creation = Promise.resolve()
      .then(() => this.#rendererFactory(this.#graph, container, settings))
      .then((renderer) => this.#initializeRenderer(renderer, container))
      .catch((error: unknown) => {
        if (this.#destroyed || this.#container !== container) return undefined;
        throw error;
      });
    this.#rendererPromise = creation;
    void creation.catch(() => undefined);
  }

  #initializeRenderer(renderer: SigmaRendererPort, container: HTMLElement): SigmaRendererPort | undefined {
    if (this.#destroyed || this.#container !== container) {
      renderer.kill();
      return undefined;
    }
    try {
      renderer.on('clickNode', this.#handleClickNode);
      renderer.on('clickStage', this.#handleClickStage);
      renderer.on('enterNode', this.#handleEnterNode);
      renderer.on('leaveNode', this.#handleLeaveNode);
      renderer.getCamera().on('updated', this.#handleCameraUpdate);
      renderer.on('afterRender', this.#handleAfterRender);
      renderer.on('resize', this.#handleResize);
      this.#renderer = renderer;
      if (this.#visualMode === 'galaxy') {
        this.#orbitPlanetLayer = createOrbitPlanetLayer(
          renderer,
          this.#graph,
          () => this.#visibleNodeIds,
        );
      }
      this.#refreshReducers();
    } catch (error) {
      renderer.kill();
      throw error;
    }

    const scheduler = this.#scheduler;
    if (scheduler !== undefined) {
      try {
        const effectsRuntime = this.#effectsRuntimeFactory({
          renderer,
          graph: this.#graph,
          initialView: this.#effectsState,
          getVisible: () => this.#visibleNodeIds,
          getInteraction: () => this.#interaction,
          scheduler,
          onDiagnostics: this.#onEffectsDiagnostics,
        });
        this.#effectsRuntime = effectsRuntime;
        const document = container.ownerDocument;
        this.#document = document;
        document.addEventListener?.('visibilitychange', this.#handleDocumentVisibility);
        effectsRuntime.setDocumentVisible(!document.hidden);
        void effectsRuntime.initialize();
      } catch {
        console.error('Graph effects construction failed');
      }
    }
    return renderer;
  }

  readonly #handleClickNode = (payload?: unknown): void => {
    const node = (payload as { node?: unknown } | undefined)?.node;
    if (typeof node === 'string') this.#callbacks.onSelectEntity?.(node);
  };

  readonly #handleClickStage = (): void => {
    this.#callbacks.onSelectEntity?.(undefined);
  };

  readonly #handleEnterNode = (payload?: unknown): void => {
    const node = (payload as { node?: unknown } | undefined)?.node;
    if (typeof node === 'string') this.#callbacks.onHoverEntity?.(node);
  };

  readonly #handleLeaveNode = (payload?: unknown): void => {
    const node = (payload as { node?: unknown } | undefined)?.node;
    if (this.#interaction.hoveredEntityId === undefined || this.#interaction.hoveredEntityId === node) {
      this.#callbacks.onHoverEntity?.(undefined);
    }
  };

  readonly #handleCameraUpdate = (state: CameraState): void => {
    this.#effectsRuntime?.cameraChanged();
    this.#scheduleOrbitCameraRefresh();
    this.#callbacks.onCameraRatioChange?.(state.ratio);
  };

  #scheduleOrbitCameraRefresh(): void {
    if (this.#visualMode !== 'galaxy') return;
    if (this.#orbitCameraSettleTimer !== undefined) clearTimeout(this.#orbitCameraSettleTimer);
    this.#orbitCameraSettleTimer = setTimeout(() => {
      this.#orbitCameraSettleTimer = undefined;
      if (!this.#destroyed) {
        this.#refreshOrbitViewportAnchor();
        this.#renderer?.scheduleRefresh();
      }
    }, ORBIT_CAMERA_SETTLE_DELAY_MS);
  }

  readonly #handleAfterRender = (): void => {
    this.#effectsRuntime?.sigmaRendered();
    this.#refreshScreenLabelPolicy();
  };

  readonly #handleResize = (): void => {
    this.#effectsRuntime?.resized();
    this.#refreshScreenLabelPolicy();
  };

  readonly #handleDocumentVisibility = (): void => {
    const document = this.#document;
    if (document !== undefined) this.#effectsRuntime?.setDocumentVisible(!document.hidden);
  };

  async #getRenderer(): Promise<SigmaRendererPort | undefined> {
    if (this.#destroyed) return undefined;
    const pending = this.#rendererPromise;
    const renderer = this.#renderer ?? await pending;
    if (this.#destroyed) return undefined;
    return renderer;
  }

  async rendererReady(): Promise<boolean> {
    return await this.#getRenderer() !== undefined;
  }

  #transitionStarted(
    layout: LayoutName,
    generation: number,
    reducedMotion: boolean,
    animated: boolean,
    observer?: LayoutTransitionObserver,
  ): LayoutTransitionBoundary {
    const boundary = Object.freeze({
      layout,
      generation,
      reducedMotion,
      animated,
      startedAt: this.#scheduler?.now() ?? performance.now(),
    });
    this.#effectsRuntime?.transitionStarted(boundary);
    observer?.onStart?.(boundary);
    return boundary;
  }

  #transitionSettled(
    started: LayoutTransitionBoundary,
    observer?: LayoutTransitionObserver,
  ): void {
    const settledAt = this.#scheduler?.now() ?? performance.now();
    const boundary: LayoutSettledBoundary = Object.freeze({
      ...started,
      settledAt,
      duration: Math.max(0, settledAt - started.startedAt),
    });
    this.#effectsRuntime?.transitionSettled(boundary);
    observer?.onSettled?.(boundary);
  }

  #selectAllowedLabels(renderer: SigmaRendererPort): ReadonlySet<string> {
    const dimensions = renderer.getDimensions();
    if (dimensions.width <= 0 || dimensions.height <= 0) return new Set();
    const orderedPriorities = new Map(
      (this.#prioritizedLabelIds ?? []).map((id, index) => [id, index + 1]),
    );
    const selectedId = this.#interaction.selectedEntityId;
    const candidates: GraphLabelCandidate[] = [];
    const nodeObstacles: GraphLabelNodeObstacle[] = [];
    for (const nodeId of this.#visibleNodeIds) {
      const attributes = this.#graph.getNodeAttributes(nodeId);
      const explicitPriority = orderedPriorities.get(nodeId);
      const selected = nodeId === selectedId;
      const rawScaled = renderer.scaleSize(attributes.size);
      // The label gate must see the same zoom-responsive size the node will
      // actually render at; capping at the static overview caps kept every
      // non-structural label locked below the threshold at any zoom.
      const scaledSize = this.#visualMode === 'galaxy'
        ? orbitZoomedScreenSize(
          attributes.size,
          orbitScreenNodeCap(attributes.type),
          renderer.getCamera().ratio,
          rawScaled,
        )
        : rawScaled;
      const point = renderer.graphToViewport({ x: attributes.x, y: attributes.y });
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      nodeObstacles.push({ id: nodeId, x: point.x, y: point.y, radius: scaledSize });
      // Dense Instrument: hubs + prioritized only — repos/files do not always fight for labels.
      const structurallyImportant = attributes.type === 'owner' || attributes.type === 'domain';
      if (!selected
        && explicitPriority === undefined
        && !structurallyImportant
        && scaledSize < LABEL_RENDERED_SIZE_THRESHOLD) continue;
      candidates.push({
        id: nodeId,
        x: point.x,
        y: point.y,
        nodeSize: scaledSize,
        labelWidth: estimateGraphLabelWidth(attributes.label, LABEL_FONT_SIZE),
        labelHeight: LABEL_FONT_SIZE,
        priority: selected
          ? 0
          : explicitPriority ?? labelTypePriority(attributes.type),
        required: selected,
      });
    }
    const maximumLabels = Math.max(
      3,
      Math.min(18, Math.floor((dimensions.width * dimensions.height) / LABEL_BUDGET_AREA)),
    );
    return selectGraphLabelIds(candidates, dimensions, { maximumLabels, nodeObstacles });
  }

  /**
   * Dense Instrument screen caps, made zoom-responsive via orbit-zoom: at the
   * overview ratio the legacy caps hold byte-identically, while zooming in
   * grows both the floor and the ceiling, so nodes get visibly larger (and
   * their labels unlock) instead of staying pinned specks in a black void.
   */
  #wrapDenseInstrumentReducers(
    renderer: SigmaRendererPort,
    base: AppearanceReducers,
  ): AppearanceReducers {
    if (this.#visualMode !== 'galaxy') return base;
    return Object.freeze({
      nodeReducer: (nodeId: string, attributes: MemoryNodeAttributes) => {
        const partial = base.nodeReducer(nodeId, attributes);
        if (partial.hidden || typeof partial.size !== 'number') return partial;
        const screen = renderer.scaleSize(partial.size);
        if (!Number.isFinite(screen) || screen <= 0) return partial;
        const target = orbitZoomedScreenSize(
          partial.size,
          orbitScreenNodeCap(attributes.type),
          renderer.getCamera().ratio,
          screen,
        );
        if (target === screen) return partial;
        return { ...partial, size: partial.size * (target / screen) };
      },
      edgeReducer: (edgeId: string, attributes: MemoryEdgeAttributes) => {
        const partial = base.edgeReducer(edgeId, attributes);
        if (partial.hidden || typeof partial.size !== 'number') return partial;
        const screen = renderer.scaleSize(partial.size);
        if (!Number.isFinite(screen) || screen <= 0) return partial;
        const target = orbitZoomedScreenSize(
          partial.size,
          orbitScreenEdgeCap(),
          renderer.getCamera().ratio,
          screen,
          ORBIT_ZOOM_EDGE_GROWTH_EXPONENT,
        );
        if (target === screen) return partial;
        return { ...partial, size: partial.size * (target / screen) };
      },
    });
  }

  #reducers(renderer: SigmaRendererPort): AppearanceReducers {
    this.#allowedLabelIds = this.#selectAllowedLabels(renderer);
    return this.#wrapDenseInstrumentReducers(
      renderer,
      createAppearanceReducers(
        this.#graph,
        this.#visibleNodeIds,
        this.#interaction,
        this.#prioritizedLabelIds,
        this.#allowedLabelIds,
        this.#visibleEdgeIds,
      ),
    );
  }

  #refreshScreenLabelPolicy(): void {
    const renderer = this.#renderer;
    if (!renderer || this.#destroyed) return;
    const next = this.#selectAllowedLabels(renderer);
    if (readonlySetsMatch(this.#allowedLabelIds, next)) return;
    this.#allowedLabelIds = next;
    const reducers = this.#wrapDenseInstrumentReducers(
      renderer,
      createAppearanceReducers(
        this.#graph,
        this.#visibleNodeIds,
        this.#interaction,
        this.#prioritizedLabelIds,
        next,
        this.#visibleEdgeIds,
      ),
    );
    renderer.setSettings({
      nodeReducer: reducers.nodeReducer,
      edgeReducer: reducers.edgeReducer,
    });
    renderer.scheduleRefresh();
  }

  #refreshReducers(): void {
    const renderer = this.#renderer;
    if (!renderer) return;
    const reducers = this.#reducers(renderer);
    renderer.setSettings({
      nodeReducer: reducers.nodeReducer,
      edgeReducer: reducers.edgeReducer,
    });
    renderer.refresh();
  }

  setVisibility(nodeIds: ReadonlySet<string>, edgeIds?: ReadonlySet<string>): void {
    for (const nodeId of nodeIds) {
      if (!this.#graph.hasNode(nodeId)) throw new TypeError(`unknown visible node ${nodeId}`);
    }
    const nextEdgeIds: ReadonlySet<string> = edgeIds === undefined
      ? new Set(this.#graph.edges().filter((edgeId) => {
        const [source, target] = this.#graph.extremities(edgeId);
        return nodeIds.has(source) && nodeIds.has(target);
      }))
      : edgeIds;
    for (const edgeId of nextEdgeIds) {
      if (!this.#graph.hasEdge(edgeId)) throw new TypeError(`unknown visible edge ${edgeId}`);
    }
    this.#materializedNodeIds = nodeIds;
    this.#materializedEdgeIds = nextEdgeIds;
    this.#applyEffectiveVisibility();
  }

  /**
   * Effective render set = materialized tier set ∪ deep-zoom viewport anchor
   * (when active). The anchor only ever adds nodes and their local edges, so
   * the materialization budgets hold exactly, and zooming back out restores
   * the materialized set byte-identically. Anchor edges always connect nodes
   * inside the same effective set, so one Orbit hit model still validates the
   * whole render set (hit-set ≡ render-set).
   */
  #applyEffectiveVisibility(): void {
    let nodeIds = this.#materializedNodeIds;
    let edgeIds = this.#materializedEdgeIds;
    if (this.#anchorActive && this.#anchorNodeIds.size > 0) {
      nodeIds = new Set([...nodeIds, ...this.#anchorNodeIds]);
      edgeIds = new Set([...edgeIds, ...this.#anchorEdgeIds]);
    }
    const orbitHitModel = this.#visualMode === 'galaxy'
      ? createOrbitHitModel(this.#graph, { nodeIds, edgeIds })
      : undefined;
    const renderableNodeIds = orbitHitModel?.renderableNodeIds ?? nodeIds;
    const renderableEdgeIds = orbitHitModel?.renderableEdgeIds ?? edgeIds;
    if (readonlySetsEqual(this.#visibleNodeIds, renderableNodeIds)
      && readonlySetsEqual(this.#visibleEdgeIds, renderableEdgeIds)) {
      return;
    }
    this.#visibleNodeIds = toImmutableReadonlySet(renderableNodeIds);
    this.#visibleEdgeIds = toImmutableReadonlySet(renderableEdgeIds);
    this.#effectsRuntime?.setView(this.#effectsState, this.#visibleNodeIds);
    this.#orbitPlanetLayer?.redraw();
    this.#refreshReducers();
  }

  /**
   * Deep-zoom viewport anchoring (Orbit only). The Orbit world is a sparse
   * hollow ring, so a deep zoom can land on pure void — no nodes, no labels,
   * just edge streaks. Past the activation scale this unions the nodes nearest
   * to the viewport into the render set; when the viewport is a true void it
   * anchors on the globally nearest node and aims the camera at it, so a deep
   * zoom always lands on real content. Runs on the existing camera-settle
   * boundary (debounced), never during the gesture itself.
   */
  #refreshOrbitViewportAnchor(): void {
    if (this.#visualMode !== 'galaxy') return;
    const renderer = this.#renderer;
    if (!renderer || this.#destroyed) return;
    const ratio = renderer.getCamera().ratio;
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const active = resolveViewportAnchorActive(1 / ratio, this.#anchorActive);
    if (!active) {
      if (this.#anchorActive) {
        this.#anchorActive = false;
        this.#anchorNodeIds = EMPTY_ANCHOR_SET;
        this.#anchorEdgeIds = EMPTY_ANCHOR_SET;
        this.#applyEffectiveVisibility();
      }
      return;
    }
    const { width, height } = renderer.getDimensions();
    if (width <= 0 || height <= 0) return;
    const candidates: ViewportAnchorCandidate[] = [];
    for (const nodeId of this.#graph.nodes()) {
      const attributes = this.#graph.getNodeAttributes(nodeId);
      const point = renderer.graphToViewport({ x: attributes.x, y: attributes.y });
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      candidates.push({ id: nodeId, x: point.x, y: point.y });
    }
    const selection = selectViewportAnchorNodes(
      candidates,
      width,
      height,
      ORBIT_VIEWPORT_ANCHOR_NODE_LIMIT,
    );
    this.#anchorActive = true;
    if (selection.nearestId === undefined) {
      this.#updateAnchorSets(new Set(selection.inViewIds));
      return;
    }
    // True void: anchor on the nearest node plus its deterministic 1-hop
    // context, then aim the camera at it.
    const anchorNodeIds = new Set([selection.nearestId]);
    for (const neighborId of this.#graph.neighbors(selection.nearestId).sort()) {
      if (anchorNodeIds.size >= ORBIT_VIEWPORT_ANCHOR_NODE_LIMIT) break;
      anchorNodeIds.add(neighborId);
    }
    this.#updateAnchorSets(anchorNodeIds);
    if (renderer.viewportToFramedGraph === undefined) return;
    const attributes = this.#graph.getNodeAttributes(selection.nearestId);
    const framed = renderer.viewportToFramedGraph(
      renderer.graphToViewport({ x: attributes.x, y: attributes.y }),
    );
    if (!Number.isFinite(framed.x) || !Number.isFinite(framed.y)) return;
    void this.#animateCamera(renderer, { x: framed.x, y: framed.y, angle: 0 });
  }

  #updateAnchorSets(anchorNodeIds: ReadonlySet<string>): void {
    const unionNodeIds = new Set([...this.#materializedNodeIds, ...anchorNodeIds]);
    const edges: ViewportAnchorEdge[] = [];
    for (const edgeId of this.#graph.edges()) {
      const [source, target] = this.#graph.extremities(edgeId);
      edges.push({ id: edgeId, source, target });
    }
    const anchorEdgeIds = selectViewportAnchorEdges(
      edges,
      unionNodeIds,
      anchorNodeIds,
      ORBIT_VIEWPORT_ANCHOR_EDGE_LIMIT,
    );
    const nextNodeIds = toImmutableReadonlySet(anchorNodeIds);
    const nextEdgeIds = toImmutableReadonlySet(anchorEdgeIds);
    if (readonlySetsEqual(this.#anchorNodeIds, nextNodeIds)
      && readonlySetsEqual(this.#anchorEdgeIds, nextEdgeIds)) {
      return;
    }
    this.#anchorNodeIds = nextNodeIds;
    this.#anchorEdgeIds = nextEdgeIds;
    this.#applyEffectiveVisibility();
  }

  setInteraction(state: GraphInteractionState): void {
    if (graphInteractionsEqual(this.#interaction, state)) return;
    this.#interaction = Object.freeze({
      selectedEntityId: state.selectedEntityId,
      hoveredEntityId: state.hoveredEntityId,
    });
    this.#effectsRuntime?.setInteraction(this.#interaction);
    this.#orbitPlanetLayer?.redraw();
    this.#refreshReducers();
  }

  setEffectsState(state: GraphEffectsState): void {
    if (this.#destroyed) return;
    this.#effectsState = Object.freeze({
      ...state,
      prioritizedEdgeIds: Object.freeze([...state.prioritizedEdgeIds]),
      temporal: Object.freeze({
        ...state.temporal,
        activeEntityIds: Object.freeze([...state.temporal.activeEntityIds]),
        futureEntityIds: Object.freeze([...state.temporal.futureEntityIds]),
      }),
    });
    this.#effectsRuntime?.setView(this.#effectsState, this.#visibleNodeIds);
  }

  setPrioritizedLabels(nodeIds?: PrioritizedLabelIds): void {
    if (nodeIds === undefined) {
      this.#prioritizedLabelIds = undefined;
      this.#refreshReducers();
      return;
    }
    const copiedIds: string[] = [];
    const seen = new Set<string>();
    for (const nodeId of nodeIds) {
      if (!this.#graph.hasNode(nodeId)) throw new TypeError(`unknown prioritized label node ${nodeId}`);
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      copiedIds.push(nodeId);
    }
    this.#prioritizedLabelIds = Object.freeze(copiedIds);
    this.#refreshReducers();
  }

  #setPositions(
    layout: LayoutName,
    progress = 1,
    starts?: ReadonlyMap<string, { x: number; y: number }>,
  ): void {
    this.#graph.updateEachNodeAttributes((nodeId, attributes) => {
      const target = this.#layouts.get(layout, nodeId);
      if (!starts || progress >= 1) return { ...attributes, x: target.x, y: target.y };
      const start = starts.get(nodeId)!;
      return {
        ...attributes,
        x: start.x + (target.x - start.x) * progress,
        y: start.y + (target.y - start.y) * progress,
      };
    });
    this.#renderer?.scheduleRefresh();
  }

  #cancelTransition(): void {
    if (this.#animationFrame !== undefined) this.#scheduler?.cancelFrame(this.#animationFrame);
    this.#animationFrame = undefined;
    const resolve = this.#resolveTransition;
    this.#resolveTransition = undefined;
    resolve?.();
  }

  async transitionTo(
    layout: LayoutName,
    reducedMotion: boolean,
    observer?: LayoutTransitionObserver,
  ): Promise<void> {
    const generation = ++this.#transitionGeneration;
    this.#reducedMotion = reducedMotion;
    this.#cancelTransition();
    if (reducedMotion) {
      const started = this.#transitionStarted(layout, generation, true, false, observer);
      this.#setPositions(layout);
      if (!this.#destroyed && generation === this.#transitionGeneration) {
        this.#transitionSettled(started, observer);
      }
      return;
    }

    let renderer: SigmaRendererPort | undefined;
    try {
      renderer = await this.#getRenderer();
    } catch (error) {
      if (this.#destroyed || generation !== this.#transitionGeneration) return;
      throw error;
    }
    if (!renderer || this.#destroyed || generation !== this.#transitionGeneration) return;

    const alreadyAtTarget = this.#graph.nodes().every((nodeId) => {
      const attributes = this.#graph.getNodeAttributes(nodeId);
      const target = this.#layouts.get(layout, nodeId);
      return attributes.x === target.x && attributes.y === target.y;
    });
    if (alreadyAtTarget || !this.#scheduler) {
      const started = this.#transitionStarted(layout, generation, false, false, observer);
      this.#setPositions(layout);
      if (!this.#destroyed && generation === this.#transitionGeneration) {
        this.#transitionSettled(started, observer);
      }
      return;
    }

    const starts = new Map(this.#graph.nodes().map((nodeId) => {
      const { x, y } = this.#graph.getNodeAttributes(nodeId);
      return [nodeId, { x, y }] as const;
    }));
    const started = this.#transitionStarted(layout, generation, false, true, observer);
    const startedAt = started.startedAt;

    await new Promise<void>((resolve) => {
      this.#resolveTransition = resolve;
      const step = (now: number): void => {
        if (this.#destroyed || generation !== this.#transitionGeneration) {
          this.#resolveTransition = undefined;
          resolve();
          return;
        }
        const elapsed = Math.max(0, now - startedAt);
        const rawProgress = Math.min(1, elapsed / STORED_LAYOUT_TRANSITION_MS);
        this.#setPositions(layout, easeInOutCubic(rawProgress), starts);
        if (rawProgress < 1) {
          this.#animationFrame = this.#scheduler!.requestFrame(step);
          return;
        }
        this.#setPositions(layout);
        this.#animationFrame = undefined;
        this.#resolveTransition = undefined;
        resolve();
      };
      this.#animationFrame = this.#scheduler!.requestFrame(step);
    });
    if (!this.#destroyed && generation === this.#transitionGeneration) {
      this.#transitionSettled(started, observer);
    }
  }

  #animateCamera(renderer: SigmaRendererPort, target: Partial<CameraState>): Promise<void> {
    const camera = renderer.getCamera();
    if (this.#reducedMotion) {
      camera.setState(target);
      renderer.refresh();
      return Promise.resolve();
    }
    return camera.animate(target, { duration: STORED_LAYOUT_TRANSITION_MS });
  }

  async focusEntity(id: string): Promise<void> {
    if (!this.#graph.hasNode(id)) throw new TypeError(`unknown node ${id}`);
    const renderer = await this.#getRenderer();
    if (!renderer) return;
    renderer.refresh();
    const display = renderer.getNodeDisplayData(id);
    if (!display) throw new Error(`node ${id} has no display position`);
    const camera = renderer.getCamera();
    await this.#animateCamera(renderer, {
      x: display.x,
      y: display.y,
      angle: 0,
      ratio: camera.getBoundedRatio(Math.min(camera.ratio, 0.42)),
    });
  }

  async fit(): Promise<void> {
    const renderer = await this.#getRenderer();
    if (!renderer) return;
    renderer.refresh();
    const points = [...this.#visibleNodeIds]
      .map((nodeId) => renderer.getNodeDisplayData(nodeId))
      .filter((point): point is Pick<NodeDisplayData, 'x' | 'y'> => point !== undefined);
    if (points.length === 0) {
      await this.#animateCamera(renderer, { x: 0.5, y: 0.5, angle: 0, ratio: 1 });
      return;
    }
    const minimumX = Math.min(...points.map((point) => point.x));
    const maximumX = Math.max(...points.map((point) => point.x));
    const minimumY = Math.min(...points.map((point) => point.y));
    const maximumY = Math.max(...points.map((point) => point.y));
    const dimensions = renderer.getDimensions();
    const aspect = dimensions.height > 0 ? dimensions.width / dimensions.height : 1;
    const span = Math.max(maximumX - minimumX, (maximumY - minimumY) * aspect, 0.04);
    const camera = renderer.getCamera();
    await this.#animateCamera(renderer, {
      x: (minimumX + maximumX) / 2,
      y: (minimumY + maximumY) / 2,
      angle: 0,
      ratio: camera.getBoundedRatio(span * 1.42),
    });
  }

  async zoomBy(factor: number): Promise<void> {
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new TypeError('zoom factor must be a positive finite number');
    }
    const renderer = await this.#getRenderer();
    if (!renderer) return;
    const camera = renderer.getCamera();
    await this.#animateCamera(renderer, { ratio: camera.getBoundedRatio(camera.ratio / factor) });
  }

  async reset(): Promise<void> {
    const renderer = await this.#getRenderer();
    if (!renderer) return;
    await this.#animateCamera(renderer, { x: 0.5, y: 0.5, angle: 0, ratio: 1 });
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#transitionGeneration += 1;
    this.#cancelTransition();
    if (this.#orbitCameraSettleTimer !== undefined) clearTimeout(this.#orbitCameraSettleTimer);
    this.#orbitCameraSettleTimer = undefined;

    const renderer = this.#renderer;
    const effectsRuntime = this.#effectsRuntime;
    const orbitPlanetLayer = this.#orbitPlanetLayer;
    const document = this.#document;
    this.#renderer = undefined;
    this.#rendererPromise = undefined;
    this.#container = undefined;
    this.#effectsRuntime = undefined;
    this.#orbitPlanetLayer = undefined;
    this.#document = undefined;
    this.#scheduler = undefined;
    this.#callbacks = Object.freeze({});
    this.#interaction = Object.freeze({});
    this.#prioritizedLabelIds = undefined;
    this.#allowedLabelIds = undefined;
    this.#effectsState = DEFAULT_EFFECTS_STATE;

    if (!renderer) return;
    effectsRuntime?.destroy();
    orbitPlanetLayer?.destroy();
    document?.removeEventListener?.('visibilitychange', this.#handleDocumentVisibility);
    renderer.off('clickNode', this.#handleClickNode);
    renderer.off('clickStage', this.#handleClickStage);
    renderer.off('enterNode', this.#handleEnterNode);
    renderer.off('leaveNode', this.#handleLeaveNode);
    renderer.getCamera().off('updated', this.#handleCameraUpdate);
    renderer.off('afterRender', this.#handleAfterRender);
    renderer.off('resize', this.#handleResize);
    renderer.kill();
  }
}

export { SigmaGraphView as SigmaGraphController };

// Keep the concrete Sigma type reachable to declaration emit without importing it at runtime.
export type SigmaRenderer = RealSigmaRenderer;
export type { EdgeDisplayData, NodeDisplayData };
