# Two-map rendering redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (\`- [ ]\`) syntax for tracking.

**Goal:** Replace the laggy all-DOM System Map and overloaded Orbit Map with two smooth semantic-LOD graph views while retaining Snapshot V2 compatibility.

**Architecture:** First introduce a renderer-independent projection, object budgets, and RAF-coalesced camera boundary. System Map consumes them through a single PixiJS world; Orbit Map consumes them through Graphology/Sigma with camera-aligned background and a unified hit model. React receives only selection and settled LOD changes.

**Tech Stack:** Electron 43, React 19, TypeScript 5.9, PixiJS 8.19, Sigma 3, Graphology, Vitest, Playwright.

## Global Constraints

- Product UI exposes only Orbit Map (\`galaxy\`) and System Map (\`blueprint\`). Legacy \`chronicle\` layouts remain readable in Snapshot V2.
- Grid/background, edges, nodes, labels, and hit testing use one world-to-screen transform per view. HUD is a screen-space sibling.
- Do not render all entities and hide them with CSS. Budgets: overview \`64 nodes / 96 edges / 64 labels\`; structural \`250 / 400 / 120\`; focus \`600 / 1000 / 180\`.
- Preserve last-known-good startup rendering and refresh semantics.
- Validate the real 5,070-node snapshot plus deterministic 20k and 50k skewed fixtures in packaged Electron.
- System cables meet card edges flush; Orbit children fan outward locally from their planet.
- Every task starts with a focused failing test, then the minimal implementation, focused verification, and a commit.

## File Map

| Path | Responsibility |
| --- | --- |
| \`src/renderer/graph/render-projection.ts\` | Immutable revisioned renderer-neutral graph projection. |
| \`src/renderer/graph/semantic-lod.ts\` | Budgets, ranking, selected/search forcing, hysteresis. |
| \`src/renderer/graph/camera-contract.ts\` | RAF-coalesced camera-to-React publish boundary. |
| \`src/renderer/graph/projection-worker.ts\` | Worker protocol for layout/community computations and stale-revision discard. |
| \`src/renderer/modes/system-map-layout.ts\` | Fixed balanced System Map geometry. |
| \`src/renderer/modes/system-map-cables.ts\` | Orthogonal flush card-edge routes. |
| \`src/renderer/modes/SystemMapPixiView.tsx\` | Pixi host with one world and React HUD boundary. |
| \`src/renderer/modes/system-map-pixi-scene.ts\` | Pixi draw layers, counters, spatial hit index. |
| \`src/renderer/modes/orbit-layout.ts\` | Stable ring and local outward fan geometry. |
| \`src/renderer/modes/orbit-materialization.ts\` | Orbit LOD render sets and edge policy. |
| \`tests/fixtures/scale-snapshot.ts\` | 5k/20k/50k realistic deterministic fixtures. |
| \`tests/e2e/two-map-scale.spec.ts\` | Packaged interaction/scale gates. |

### Task 1: Shared projection, LOD, and camera contract

**Files:**

- Create: \`src/renderer/graph/render-projection.ts\`
- Create: \`src/renderer/graph/semantic-lod.ts\`
- Create: \`src/renderer/graph/camera-contract.ts\`
- Create: \`src/renderer/graph/projection-worker.ts\`
- Create: \`tests/unit/semantic-lod.test.ts\`
- Create: \`tests/unit/camera-contract.test.ts\`

**Interfaces:**

- Consumes: \`SnapshotV2\`, \`ExplorerState\`, stable Graphology IDs.
- Produces: \`RenderProjection\`, \`materializeTier\`, \`RafCameraPublisher\`, and \`ProjectionWorkerClient\`.

- [ ] **Step 1: Write failing LOD/camera tests**

\`\`\`ts
const immediateTestScheduler = (callback: FrameRequestCallback): number => {
  callback(16);
  return 1;
};
const makeNodes = (count: number) => Array.from({ length: count }, (_, index) => ({ id: \`n-\${index}\`, degree: index, timestamp: \`2026-01-\${String((index % 28) + 1).padStart(2, '0')}\` }));
const makeEdges = (count: number) => Array.from({ length: count }, (_, index) => ({ id: \`e-\${index}\`, source: \`n-\${index % 100}\`, target: \`n-\${(index + 1) % 100}\` }));

test('overview caps objects and force-keeps selection', () => {
  const result = materializeTier({ tier: 'overview', nodes: makeNodes(100), edges: makeEdges(200), selectedIds: new Set(['n-99']) });
  expect(result.nodeIds.size).toBeLessThanOrEqual(64);
  expect(result.edgeIds.size).toBeLessThanOrEqual(96);
  expect(result.nodeIds.has('n-99')).toBe(true);
});

test('camera publishes only the newest state in an animation frame', () => {
  const publish = vi.fn();
  const camera = new RafCameraPublisher(publish, immediateTestScheduler);
  camera.offer({ x: 1, y: 2, scale: 1 });
  camera.offer({ x: 3, y: 4, scale: 2 });
  expect(publish).toHaveBeenLastCalledWith({ x: 3, y: 4, scale: 2 });
});

test('discards a worker result older than the requested projection revision', async () => {
  const fakeWorker = createFakeProjectionWorker();
  const client = new ProjectionWorkerClient(fakeWorker);
  client.request({ revision: 2, kind: 'orbit-community', entityIds: ['a'] });
  fakeWorker.respond({ revision: 1, positions: {}, communities: {} });
  expect(client.latest()).toBeUndefined();
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/semantic-lod.test.ts tests/unit/camera-contract.test.ts\`

Expected: FAIL because these contracts do not exist.

- [ ] **Step 3: Implement minimal contracts**

\`\`\`ts
export type SemanticTier = 'overview' | 'structural' | 'focus';
export interface RenderBudget { readonly nodes: number; readonly edges: number; readonly labels: number; }
export const RENDER_BUDGETS: Readonly<Record<SemanticTier, RenderBudget>> = Object.freeze({
  overview: { nodes: 64, edges: 96, labels: 64 },
  structural: { nodes: 250, edges: 400, labels: 120 },
  focus: { nodes: 600, edges: 1000, labels: 180 },
});
export interface RenderProjection {
  readonly revision: number;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly parentById: Readonly<Record<string, string | undefined>>;
}
export interface ProjectionWorkerRequest { readonly revision: number; readonly kind: 'system-layout' | 'orbit-community'; readonly entityIds: readonly string[]; }
export interface ProjectionWorkerResult { readonly revision: number; readonly positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>; readonly communities: Readonly<Record<string, string>>; }
\`\`\`

Rank forced-visible IDs first, then direct relationship depth, search/selection relevance, recency, degree, and stable ID. Keep a tier until scale crosses its threshold plus/minus \`0.04\`.
Implement \`ProjectionWorkerClient.request(request)\` so it replaces the in-flight requested revision, accepts only a result whose revision equals that revision, and leaves the previous valid projection visible for a worker error or stale result.

- [ ] **Step 4: Verify**

Run: \`npm test -- tests/unit/semantic-lod.test.ts tests/unit/camera-contract.test.ts && npx tsc --noEmit\`

Expected: PASS, exit code \`0\`.

- [ ] **Step 5: Commit**

\`\`\`powershell
git add src/renderer/graph/render-projection.ts src/renderer/graph/semantic-lod.ts src/renderer/graph/camera-contract.ts src/renderer/graph/projection-worker.ts tests/unit/semantic-lod.test.ts tests/unit/camera-contract.test.ts
git commit -m "feat: add shared semantic graph projection"
\`\`\`

### Task 2: Deterministic 5k/20k/50k fixtures and trace harness

**Files:**

- Create: \`tests/fixtures/scale-snapshot.ts\`
- Create: \`tests/unit/scale-snapshot.test.ts\`
- Modify: \`tests/e2e/helpers.ts\`
- Modify: \`tests/e2e/performance.spec.ts\`

**Interfaces:**

- Consumes: valid baseline \`SnapshotV2\` and \`deriveOpaqueId\`.
- Produces: \`createScaleSnapshot(base, targetEntityCount)\` and \`measureInteractionTrace(page, surface)\`.

- [ ] **Step 1: Write the failing fixture test**

\`\`\`ts
test.each([5_070, 20_000, 50_000])('creates a valid skewed %i-entity fixture', (target) => {
  const snapshot = createScaleSnapshot(baseline as SnapshotV2, target);
  expect(snapshot.entities).toHaveLength(target);
  expect(snapshot.entities.filter((entity) => entity.type === 'owner')).toHaveLength(1);
  expect(new Set(snapshot.entities.map((entity) => entity.id)).size).toBe(target);
  expect(snapshot.entities.filter((entity) => entity.type === 'file').length).toBeGreaterThan(target * 0.5);
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/scale-snapshot.test.ts\`

Expected: FAIL because \`createScaleSnapshot\` is unavailable.

- [ ] **Step 3: Implement cloning and trace collection**

\`\`\`ts
export function createScaleSnapshot(base: SnapshotV2, targetEntityCount: number): SnapshotV2 {
  if (!Number.isInteger(targetEntityCount) || targetEntityCount < base.entities.length) {
    throw new TypeError('targetEntityCount must be an integer at least as large as baseline');
  }
  // Clone domain/repository/file groups with deriveOpaqueId, retain one owner,
  // remap every relationship endpoint, and use deterministic layout offsets.
}
\`\`\`

The trace records frame intervals, long tasks, camera publication delay, renderer counters, and sampled displayed-ID hit tests over 15 seconds in the packaged Electron app.

- [ ] **Step 4: Verify**

Run: \`npm test -- tests/unit/scale-snapshot.test.ts tests/unit/system-map-growth.test.ts\`

Expected: PASS and every relationship endpoint exists.

- [ ] **Step 5: Commit**

\`\`\`powershell
git add tests/fixtures/scale-snapshot.ts tests/unit/scale-snapshot.test.ts tests/e2e/helpers.ts tests/e2e/performance.spec.ts
git commit -m "test: add scale graph fixtures and trace harness"
\`\`\`

### Task 3: Restore balanced System Map geometry and flush connectors

**Files:**

- Modify: \`src/renderer/modes/system-map-layout.ts\`
- Create: \`src/renderer/modes/system-map-cables.ts\`
- Modify: \`tests/unit/system-map-layout.test.ts\`
- Create: \`tests/unit/system-map-cables.test.ts\`

**Interfaces:**

- Consumes: \`SystemMapModel\` and \`SemanticTier\`.
- Produces: stable \`SystemMapLayout\` plus \`orthogonalCable(source, target)\`.

- [ ] **Step 1: Write failing geometry tests**

\`\`\`ts
test('maps named domains to stable balanced slots around the core', () => {
  const layout = computeSystemMapLayout(model);
  expect(layout.nodeById['domain:ai'].x).toBeLessThan(layout.nodeById[model.core.id].x);
  expect(layout.nodeById['domain:ghost'].x).toBeGreaterThan(layout.nodeById[model.core.id].x);
});

test('cable meets a card side without a protruding stub', () => {
  const cable = orthogonalCable(core, domain);
  expect(cable.points.at(-1)).toEqual({ x: domain.x - domain.width / 2, y: domain.y });
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/system-map-layout.test.ts tests/unit/system-map-cables.test.ts\`

Expected: FAIL because current layout is radial and routing is Bézier.

- [ ] **Step 3: Implement the deterministic overview**

Use a \`1000 × 660\` coordinate system with core at \`(500, 330)\`. Assign semantic slots by normalized domain label/id, with a stable hash fallback. The five default slots are AI upper-left, Trading middle-left, Unsorted lower-left, GHOST upper-right, Products lower-right. Route each edge as source-facing midpoint → elbow → target-facing midpoint; do not extend any segment beyond a card edge.

- [ ] **Step 4: Verify**

Run: \`npm test -- tests/unit/system-map-layout.test.ts tests/unit/system-map-cables.test.ts tests/unit/system-map-model.test.ts\`

Expected: PASS; no test preserves the old radial/partial-fit design.

- [ ] **Step 5: Commit**

\`\`\`powershell
git add src/renderer/modes/system-map-layout.ts src/renderer/modes/system-map-cables.ts tests/unit/system-map-layout.test.ts tests/unit/system-map-cables.test.ts
git commit -m "feat: restore balanced System Map topology"
\`\`\`

### Task 4: Replace System Map DOM/SVG with one Pixi world

**Files:**

- Create: \`src/renderer/modes/SystemMapPixiView.tsx\`
- Create: \`src/renderer/modes/system-map-pixi-scene.ts\`
- Modify: \`src/renderer/modes/BlueprintView.tsx\`
- Modify: \`src/renderer/modes/system-map-camera.ts\`
- Delete: \`src/renderer/modes/SystemMapDiagram.tsx\`
- Delete: \`src/renderer/modes/SystemMapDiagram.module.css\`
- Modify: \`src/renderer/modes/BlueprintView.module.css\`
- Create: \`tests/unit/system-map-pixi-scene.test.ts\`
- Modify: \`tests/e2e/system-map-camera.spec.ts\`

**Interfaces:**

- Consumes: Tasks 1 and 3 contracts.
- Produces: \`SystemMapPixiView\` conforming to \`GraphView\` with \`setProjection\`, \`setInteraction\`, \`fit\`, \`reset\`, and \`focusEntity\`.

- [ ] **Step 1: Write failing scene and hit-index tests**

\`\`\`ts
test('overview materializes only core, domains, and structural cables', () => {
  const scene = createSystemMapScene(overviewProjection, layout);
  expect(scene.displayedNodeIds).toHaveLength(6);
  expect(scene.displayedEdgeIds.length).toBeLessThanOrEqual(96);
});

test('spatial hits equal exactly the displayed IDs', () => {
  const scene = createSystemMapScene(focusProjection, layout);
  expect([...scene.hitIndex.ids()].sort()).toEqual([...scene.displayedNodeIds].sort());
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/system-map-pixi-scene.test.ts\`

Expected: FAIL because the Pixi scene does not exist.

- [ ] **Step 3: Implement the one-world scene**

The Pixi \`world\` contains adaptive grid, sector fields, cables, cards, labels, and hit geometry. Use batched graphics/meshes for dense entities and \`BitmapText\` only for LOD-approved labels. Build a spatial index from \`displayedNodeIds\` only. Pointer/wheel changes use \`RafCameraPublisher\`; React receives a new tier only after hysteresis changes it.

- [ ] **Step 4: Switch BlueprintView and delete full-DOM materialization**

Make \`BlueprintView\` pass structural model plus LOD render set to \`SystemMapPixiView\`. Delete \`model.nodes.map(...)\` DOM cards, SVG filter/field, and stationary CSS background. Retain a compact screen-reader list of displayed IDs only.

- [ ] **Step 5: Verify**

Run: \`npm test -- tests/unit/system-map-pixi-scene.test.ts tests/unit/system-map-camera.test.ts && npx playwright test tests/e2e/system-map-camera.spec.ts --workers=1 --reporter=line\`

Expected: PASS; fit/reset/pan/zoom work, background remains aligned, and 5k no longer creates thousands of DOM nodes.

- [ ] **Step 6: Commit**

\`\`\`powershell
git add src/renderer/modes/SystemMapPixiView.tsx src/renderer/modes/system-map-pixi-scene.ts src/renderer/modes/BlueprintView.tsx src/renderer/modes/system-map-camera.ts src/renderer/modes/BlueprintView.module.css tests/unit/system-map-pixi-scene.test.ts tests/e2e/system-map-camera.spec.ts
git rm src/renderer/modes/SystemMapDiagram.tsx src/renderer/modes/SystemMapDiagram.module.css
git commit -m "feat: render System Map in one Pixi world"
\`\`\`

### Task 5: Orbit semantic communities and outward local rays

**Files:**

- Create: \`src/renderer/modes/orbit-layout.ts\`
- Create: \`src/renderer/modes/orbit-materialization.ts\`
- Modify: \`src/renderer/modes/galaxy-model.ts\`
- Modify: \`src/renderer/modes/GalaxyView.tsx\`
- Create: \`tests/unit/orbit-layout.test.ts\`
- Create: \`tests/unit/orbit-materialization.test.ts\`

**Interfaces:**

- Consumes: Task 1 policy, \`SnapshotV2\`, Graphology, and \`ExplorerState\`.
- Produces: \`OrbitRenderSet { nodeIds, edgeIds, labelIds, positions, tier }\`.

- [ ] **Step 1: Write failing fan-out and edge-policy tests**

\`\`\`ts
test('children fan outward from their own planet', () => {
  const positions = layoutOrbitCommunity(community);
  for (const child of community.children) {
    expect(dot(subtract(positions[child.id], positions[community.planetId]), subtract(positions[community.planetId], CORE))).toBeGreaterThan(0);
  }
});

test('overview hides ordinary links and respects its budget', () => {
  const result = materializeOrbit(snapshot, state, 'overview');
  expect(result.edgeIds.length).toBeLessThanOrEqual(96);
  expect(result.edgeIds).toEqual(result.structuralEdgeIds);
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/orbit-layout.test.ts tests/unit/orbit-materialization.test.ts\`

Expected: FAIL because current Orbit reveals broad type groups and has no local fan geometry.

- [ ] **Step 3: Implement stable planets and rays**

Place communities in a deterministic domain ring. Submit Louvain community detection and ForceAtlas2 position work through \`ProjectionWorkerClient\` with \`kind: 'orbit-community'\`; discard any returned revision that is not current. Distribute children across a bounded angle centred on the core-to-planet vector; assign radial distance by rank/row so every child is outward of its parent. Keep stable ID ordering. Overview renders aggregate planets only, structural renders relevant repositories, focus renders selected neighbourhood and a truthful “more” aggregate.

- [ ] **Step 4: Stop camera-driven React rematerialization**

Replace \`useState(cameraRatio)\` as the model rebuild trigger with Task 1's publisher and hysteretic tier store. Rebuild only on snapshot revision, filters, selection/search focus, or tier crossing. Derive \`prioritizedEdgeIds\` from the render set, not from every \`activityOf\` edge.

- [ ] **Step 5: Verify and commit**

Run: \`npm test -- tests/unit/orbit-layout.test.ts tests/unit/orbit-materialization.test.ts tests/unit/galaxy-model.test.ts\`

Expected: PASS; selection stays visible and no tier budget is exceeded.

\`\`\`powershell
git add src/renderer/modes/orbit-layout.ts src/renderer/modes/orbit-materialization.ts src/renderer/modes/galaxy-model.ts src/renderer/modes/GalaxyView.tsx tests/unit/orbit-layout.test.ts tests/unit/orbit-materialization.test.ts
git commit -m "feat: add semantic Orbit communities and local rays"
\`\`\`

### Task 6: Align Sigma camera layers, drawing, and hit geometry

**Files:**

- Modify: \`src/renderer/graph/sigma-graph-view.ts\`
- Modify: \`src/renderer/graph/SigmaGraphView.tsx\`
- Modify: \`src/renderer/graph/orbit-planet-layer.ts\`
- Modify: \`src/renderer/graph/appearance-reducers.ts\`
- Create: \`tests/unit/orbit-hit-model.test.ts\`
- Modify: \`tests/e2e/modes.spec.ts\`

**Interfaces:**

- Consumes: \`OrbitRenderSet\`.
- Produces: one renderable-ID set, matching hit geometry, and a Sigma-camera-aligned grid/haze layer.

- [ ] **Step 1: Write failing alignment tests**

\`\`\`ts
test('visible planets use one radius for drawing and picking', () => {
  const model = createOrbitHitModel(renderSet);
  expect(model.drawableRadiusById).toEqual(model.pickRadiusById);
});

test('camera motion does not publish React state absent a tier change', () => {
  const controller = createControllerHarness();
  controller.cameraChanged({ ratio: 0.92 });
  controller.cameraChanged({ ratio: 0.91 });
  expect(controller.semanticPublishes).toBe(0);
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/orbit-hit-model.test.ts\`

Expected: FAIL because the planet overlay is detached from Sigma hit geometry.

- [ ] **Step 3: Implement unified adapter**

Feed only \`OrbitRenderSet.nodeIds\` and \`edgeIds\` to Sigma reducers. The grid/haze reads Sigma's camera transform in a custom layer. Remove visual-only radius values: node \`size\` is the sole drawing and picking source. Hide secondary labels/edges during movement and schedule one refresh when it settles.

- [ ] **Step 4: Verify and commit**

Run: \`npm test -- tests/unit/orbit-hit-model.test.ts tests/unit/graph-label-policy.test.ts && npx playwright test tests/e2e/modes.spec.ts --workers=1 --reporter=line\`

Expected: PASS; clicking a visible planet edge selects it, and background remains camera-aligned.

\`\`\`powershell
git add src/renderer/graph/sigma-graph-view.ts src/renderer/graph/SigmaGraphView.tsx src/renderer/graph/orbit-planet-layer.ts src/renderer/graph/appearance-reducers.ts tests/unit/orbit-hit-model.test.ts tests/e2e/modes.spec.ts
git commit -m "fix: unify Orbit camera drawing and hit targets"
\`\`\`

### Task 7: Preserve a valid map through refresh, worker, and empty-state failures

**Files:**

- Modify: \`src/renderer/app/startup-refresh.ts\`
- Modify: \`src/renderer/app/refresh-status.ts\`
- Modify: \`src/renderer/modes/BlueprintView.tsx\`
- Modify: \`src/renderer/modes/GalaxyView.tsx\`
- Create: \`src/renderer/graph/projection-recovery.ts\`
- Create: \`tests/unit/projection-recovery.test.ts\`
- Modify: \`tests/unit/app-startup-refresh.test.ts\`
- Create: \`tests/e2e/two-map-recovery.spec.ts\`

**Interfaces:**

- Consumes: last-known-good \`SnapshotV2\`, \`ProjectionWorkerClient\`, and refresh terminal status.
- Produces: \`ProjectionRecoveryState { readonly kind: 'ready' | 'refreshing' | 'recoverable-error' | 'empty'; readonly message: string }\`.

- [ ] **Step 1: Write failing recovery tests**

\`\`\`ts
test('keeps the last valid projection after a worker error', () => {
  const recovery = retainProjectionAfterFailure(previousProjection, new Error('layout worker stopped'));
  expect(recovery.projection).toBe(previousProjection);
  expect(recovery.state.kind).toBe('recoverable-error');
});

test('empty input exposes Reset and Refresh instead of a blank interactive canvas', () => {
  const state = resolveProjectionRecovery(undefined, []);
  expect(state.kind).toBe('empty');
  expect(state.actions).toEqual(['reset', 'refresh']);
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/projection-recovery.test.ts tests/unit/app-startup-refresh.test.ts\`

Expected: FAIL because renderer-level recovery state is not defined.

- [ ] **Step 3: Implement non-blocking recovery**

Keep the last valid projection mounted while background refresh or worker recomputation runs. On a refresh validation/auth/network failure, preserve it and announce a concise retry status. On worker failure or stale result, preserve it and offer an in-place retry. If there has never been a valid projection, show an explicit empty/error surface with Reset and Refresh actions and no camera event target.

- [ ] **Step 4: Verify packaged recovery**

Run: \`npm test -- tests/unit/projection-recovery.test.ts tests/unit/app-startup-refresh.test.ts && npx playwright test tests/e2e/two-map-recovery.spec.ts --workers=1 --reporter=line\`

Expected: PASS; no failure path replaces valid graph content with a spinner or partial geometry.

- [ ] **Step 5: Commit**

\`\`\`powershell
git add src/renderer/app/startup-refresh.ts src/renderer/app/refresh-status.ts src/renderer/modes/BlueprintView.tsx src/renderer/modes/GalaxyView.tsx src/renderer/graph/projection-recovery.ts tests/unit/projection-recovery.test.ts tests/unit/app-startup-refresh.test.ts tests/e2e/two-map-recovery.spec.ts
git commit -m "fix: preserve two-map recovery states"
\`\`\`

### Task 8: Remove Chronicle from UI while retaining Snapshot V2 reads

**Files:**

- Modify: \`src/renderer/App.tsx\`
- Modify: \`src/renderer/components/CommandBar.tsx\`
- Modify: \`src/renderer/app/actions.ts\`
- Modify: \`src/renderer/app/keyboard.ts\`
- Modify: \`src/renderer/graph/mode-visual-language.ts\`
- Modify: Chronicle references found by \`rg -l \"Chronicle|chronicle\" src tests README* docs\`
- Create: \`tests/unit/chronicle-compatibility.test.ts\`

**Interfaces:**

- Consumes: existing \`LayoutName\` and \`SnapshotV2.layouts\`.
- Produces: two visible modes; legacy \`chronicle\` layout remains parseable but unreachable.

- [ ] **Step 1: Write failing compatibility test**

\`\`\`ts
test('Snapshot V2 reads a legacy chronicle layout while product modes omit it', () => {
  const snapshot = parseSnapshotV2(snapshotWithChronicle);
  expect(snapshot.layouts.chronicle).toBeDefined();
  expect(PRODUCT_LAYOUTS).toEqual(['galaxy', 'blueprint']);
});
\`\`\`

- [ ] **Step 2: Verify failure**

Run: \`npm test -- tests/unit/chronicle-compatibility.test.ts\`

Expected: FAIL because Chronicle is currently in view arrays and command routing.

- [ ] **Step 3: Remove only user reachability**

Define \`PRODUCT_LAYOUTS = ['galaxy', 'blueprint'] as const\` and use it for nav, palette actions, shortcut copy, and App rendering. Remove \`ChronicleView\` imports/effects/snapshots. Do not remove \`'chronicle'\` from \`LayoutName\` or schema parsing.

- [ ] **Step 4: Verify and commit**

Run: \`npm test -- tests/unit/chronicle-compatibility.test.ts tests/unit/app-startup-refresh.test.ts && npx playwright test tests/e2e/modes.spec.ts tests/e2e/launch.spec.ts --workers=1 --reporter=line\`

Expected: PASS; no Ctrl+3/nav/palette Chronicle action, and seeded legacy Snapshot V2 launches.

\`\`\`powershell
git add src/renderer/App.tsx src/renderer/components/CommandBar.tsx src/renderer/app/actions.ts src/renderer/app/keyboard.ts src/renderer/graph/mode-visual-language.ts tests/unit/chronicle-compatibility.test.ts tests/e2e
git rm src/renderer/modes/ChronicleView.tsx src/renderer/modes/ChronicleView.module.css src/renderer/modes/chronicle-model.ts
git commit -m "feat: remove Chronicle from product navigation"
\`\`\`

### Task 9: Packaged scale gates and visual acceptance

**Files:**

- Create: \`tests/e2e/two-map-scale.spec.ts\`
- Modify: \`tests/e2e/performance.spec.ts\`
- Modify: \`tests/e2e/system-map-growth.spec.ts\`
- Modify: \`tests/e2e/visual.spec.ts\`
- Modify: \`docs/superpowers/specs/2026-07-13-two-map-rendering-redesign.md\`

**Interfaces:**

- Consumes: scale fixtures, trace harness, and renderer counters.
- Produces: 5k/20k/50k acceptance evidence for both views.

- [ ] **Step 1: Write the failing packaged gate**

\`\`\`ts
test.each([5_070, 20_000, 50_000])('both maps meet interaction limits at %i entities', async (size) => {
  const trace = await runPackagedTrace({ entities: size, modes: ['blueprint', 'galaxy'], durationMs: 15_000 });
  expect(trace.firstStableMs).toBeLessThanOrEqual(size === 5_070 ? 1_000 : size === 20_000 ? 1_500 : 2_000);
  expect(trace.p95FrameMs).toBeLessThanOrEqual(16.7);
  expect(trace.maxLongTaskMs).toBeLessThanOrEqual(50);
  expect(trace.p95CameraLatencyMs).toBeLessThanOrEqual(32);
  expect(trace.hitSamples.every((sample) => sample.matchesDisplayedId)).toBe(true);
  expect(trace.budgetViolations).toEqual([]);
});
\`\`\`

- [ ] **Step 2: Verify failure before migration completes**

Run: \`npx playwright test tests/e2e/two-map-scale.spec.ts --workers=1 --reporter=line\`

Expected: FAIL on old full-DOM/full-visibility code; preserve trace JSON in output.

- [ ] **Step 3: Add counters and reviewed visual snapshots**

Expose \`data-rendered-node-count\`, \`data-rendered-edge-count\`, \`data-rendered-label-count\`, \`data-semantic-tier\`, and \`data-camera-revision\`. Capture canonical System Map cable endpoints and Orbit local rays. Update snapshots only after direct human review, never just because Playwright produced new baselines.

- [ ] **Step 4: Run verification**

\`\`\`powershell
npm test
npm run build
npx playwright test tests/e2e/launch.spec.ts tests/e2e/security.spec.ts tests/e2e/system-map-camera.spec.ts tests/e2e/modes.spec.ts tests/e2e/two-map-scale.spec.ts --workers=1 --reporter=line
\`\`\`

Expected: all named suites pass. If full E2E needs more than 120 seconds, run focused suites within the limit and state the full-suite timeout plainly.

- [ ] **Step 5: Commit**

\`\`\`powershell
git add tests/e2e/two-map-scale.spec.ts tests/e2e/performance.spec.ts tests/e2e/system-map-growth.spec.ts tests/e2e/visual.spec.ts docs/superpowers/specs/2026-07-13-two-map-rendering-redesign.md
git commit -m "test: enforce two-map scale and interaction gates"
\`\`\`

### Task 10: Independent reviewer, judge, and release verdict

**Files:**

- Create: \`research/two-map-rendering-review.md\`
- Create: \`research/two-map-rendering-judge.md\`
- Modify: only files identified by confirmed findings.

**Interfaces:**

- Consumes: original goal, approved spec, this plan, complete diff, benchmark JSON, screenshots, and fresh test output.
- Produces: reviewer findings and an independent \`Ready\` or blocking judge verdict.

- [ ] **Step 1: Independent review**

Have a reviewer inspect requirement coverage, the full diff, LOD budgets, Snapshot V2 compatibility, startup refresh, and all benchmark evidence. Save only reproducible file/line findings to \`research/two-map-rendering-review.md\`.

- [ ] **Step 2: Fix each confirmed finding**

For every finding: add/tighten the smallest failing test, observe its failure, apply the minimal fix, rerun focused test and affected scale trace, then commit the coherent fix.

- [ ] **Step 3: Independent judge**

Give another judge the goal, spec, plan, reviewer report, final diff, test output, trace JSON, and screenshots. It writes \`Ready\` only when no confirmed issue remains and all gates pass; otherwise it lists precise blockers in \`research/two-map-rendering-judge.md\`.

- [ ] **Step 4: Final verification and audit commit**

Run: \`git diff --check && npm test && npm run build\`

Expected: all exit \`0\`; reviewer and Ready judge reports are present; no uncommitted production change remains.

\`\`\`powershell
git add research/two-map-rendering-review.md research/two-map-rendering-judge.md
git commit -m "docs: record two-map release audit"
\`\`\`
