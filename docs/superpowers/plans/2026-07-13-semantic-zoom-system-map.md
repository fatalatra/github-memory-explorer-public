# Semantic-Zoom System Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert the fixed System Map into a deterministic, Obsidian-style semantic-zoom topology that exposes every real snapshot entity and valid relationship while preserving the approved Memory Core and sector-bus visual identity.

**Architecture:** Derive an immutable hierarchy from the snapshot, compute stable world coordinates in a pure layout module, and render the result in a dedicated transformable System Map surface. A dedicated `SystemMapGraphView` implements the existing `GraphView` camera contract so shared controls, keyboard shortcuts, focus, selection, and camera ratio work without mounting Sigma.

**Tech Stack:** React 19, TypeScript 5.9, CSS Modules, inline SVG/HTML controls, Vitest 4, Playwright 1.61, Electron 43.

## Global Constraints

- Project: `GitHub Memory Explorer` at `C:\Users\Win11\Documents\Codex\2026-07-10\visualize-plugin-visualize-openai-bundled-turn\apps\github-memory-explorer`.
- Use only real `SnapshotV2` entities and relationships; never fabricate repository, artifact, activity, status, or count data.
- Preserve the internal layout key `blueprint` and the user-facing label `System Map`.
- Preserve the stable `MEMORY CORE`, colored domain sectors, sector buses, technical grid, and connector glow.
- Do not mount Sigma, Pixi, or a force simulation in System Map.
- Preserve Orbit Map and Chronicle behavior.
- Pan and zoom update the world transform outside React render; React updates only when detail level or shared app state changes.
- Respect reduced motion and the existing ExplorerStore selection, hover, filters, structural scope, temporary reveal, pins, and Inspector behavior.
- No new runtime dependencies.
- The workspace `.git` directory is empty and unusable. Each task ends with a verification checkpoint instead of a commit; do not initialize or repair Git without explicit user authorization.

---

## File structure

- `src/renderer/modes/system-map-model.ts`: snapshot-derived hierarchy, priority state, metadata, and diagnostics.
- `src/renderer/modes/system-map-layout.ts`: pure deterministic sector/ring/lane layout and world bounds.
- `src/renderer/modes/system-map-camera.ts`: pure camera math plus the DOM-backed `SystemMapGraphView` adapter.
- `src/renderer/modes/SystemMapDiagram.tsx`: accessible semantic nodes, relationship paths, and camera event surface.
- `src/renderer/modes/SystemMapDiagram.module.css`: approved visual language and semantic-level visibility rules.
- `src/renderer/modes/BlueprintView.tsx`: model/layout/camera lifecycle and shared-store bridge.
- `src/renderer/App.tsx`: System Map camera persistence and shared graph controls.
- `tests/unit/system-map-model.test.ts`: complete real-data hierarchy contract.
- `tests/unit/system-map-layout.test.ts`: deterministic growth and world-bounds contract.
- `tests/unit/system-map-camera.test.ts`: camera math and semantic thresholds.
- `tests/unit/system-map-view.test.ts`: static markup and accessibility contract.
- `tests/e2e/system-map-camera.spec.ts`: pan, zoom, fit, focus, selection, and mode persistence.
- `tests/e2e/system-map-growth.spec.ts`: synthetic five-times-growth scaling.
- `tests/e2e/visual.spec.ts`: overview, branch, and detail reference screenshots.

---

### Task 1: Derive the complete real System Map hierarchy

**Files:**
- Modify: `src/renderer/modes/system-map-model.ts`
- Modify: `tests/unit/system-map-model.test.ts`

**Interfaces:**
- Consumes: `SnapshotV2` and `Pick<ExplorerState, 'selectedEntityId' | 'hoveredEntityId' | 'savedPinIds' | 'filters' | 'structuralScope' | 'temporaryRevealEntityId'>`.
- Produces: `createSystemMapModel(snapshot, state): SystemMapModel` containing one core, dynamic sectors, repositories, child nodes, valid relationships, priority flags, and diagnostics.

- [ ] **Step 1: Replace the fixed-four-branch expectations with a failing complete-data test**

```ts
it('materializes every real entity and valid relationship without fabricated counts', () => {
  const model = createSystemMapModel(snapshot, createInitialExplorerState({ mode: 'blueprint' }));

  expect(model.core.label).toBe('fatalatra');
  expect(model.sectors.map((sector) => sector.label)).toEqual([
    'AI / Memory',
    'GHOST / GLC',
    'Products',
    'Trading',
  ]);
  expect(model.nodes).toHaveLength(snapshot.entities.length);
  expect(model.relationships).toHaveLength(snapshot.relationships.length);
  expect(model.counts).toEqual({ entities: 79, relationships: 83 });
  expect(new Set(model.nodes.map((node) => node.entity.id))).toEqual(
    new Set(snapshot.entities.map((entity) => entity.id)),
  );
});
```

- [ ] **Step 2: Run the focused test and confirm the fixed model fails**

Run: `npx vitest run tests/unit/system-map-model.test.ts`

Expected: FAIL because `core`, `sectors`, `nodes`, `relationships`, and `counts` do not exist on the old model.

- [ ] **Step 3: Define the immutable hierarchy types**

```ts
export type SystemMapNodeKind = 'core' | 'sector' | 'repository' | 'entity';

export interface SystemMapNode {
  readonly id: string;
  readonly kind: SystemMapNodeKind;
  readonly entity: Entity;
  readonly sectorId?: string;
  readonly repositoryId?: string;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly pinned: boolean;
  readonly prioritized: boolean;
  readonly metadata: readonly string[];
}

export interface SystemMapSector {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly domainEntityId?: string;
  readonly repositoryIds: readonly string[];
  readonly childEntityIds: readonly string[];
  readonly relationshipCount: number;
}

export interface SystemMapDiagnostics {
  readonly orphanEntityIds: readonly string[];
  readonly invalidRelationshipIds: readonly string[];
}

export interface SystemMapModel {
  readonly core: SystemMapNode;
  readonly sectors: readonly SystemMapSector[];
  readonly nodes: readonly SystemMapNode[];
  readonly relationships: readonly Relationship[];
  readonly counts: { readonly entities: number; readonly relationships: number };
  readonly diagnostics: SystemMapDiagnostics;
}
```

- [ ] **Step 4: Implement deterministic parent resolution and the `UNASSIGNED` sector**

Use entity `domainId` and `repositoryId` first. Resolve a repository's sector through its own `domainId`. Place any non-owner entity whose domain cannot be resolved in a synthetic layout-only sector with id `system:unassigned`; keep the real entity unchanged and list its id in `diagnostics.orphanEntityIds`. Filter only relationships whose source or target id is absent and list those relationship ids in `diagnostics.invalidRelationshipIds`.

Metadata must come only from present fields:

```ts
function entityMetadata(entity: Entity): readonly string[] {
  return Object.freeze([
    entity.timestamp,
    entity.sha?.slice(0, 8),
    entity.path,
    entity.state,
    entity.confidence,
  ].filter((value): value is string => value !== undefined && value.length > 0));
}
```

- [ ] **Step 5: Add priority and malformed-snapshot tests**

```ts
it('prioritizes selected, hovered, pinned, and temporarily revealed entities', () => {
  const repository = snapshot.entities.find((entity) => entity.label === 'signal-platform')!;
  const model = createSystemMapModel(snapshot, createInitialExplorerState({
    mode: 'blueprint',
    selectedEntityId: repository.id,
    hoveredEntityId: repository.id,
    savedPinIds: [repository.id],
    temporaryRevealEntityId: repository.id,
  }));
  expect(model.nodes.find((node) => node.id === repository.id)).toMatchObject({
    selected: true,
    hovered: true,
    pinned: true,
    prioritized: true,
  });
});
```

- [ ] **Step 6: Run the model tests**

Run: `npx vitest run tests/unit/system-map-model.test.ts`

Expected: PASS with all 79 entities and 83 relationships represented.

---

### Task 2: Compute a deterministic growth-safe layout

**Files:**
- Create: `src/renderer/modes/system-map-layout.ts`
- Create: `tests/unit/system-map-layout.test.ts`

**Interfaces:**
- Consumes: `SystemMapModel` and optional `previous?: SystemMapLayout`.
- Produces: `computeSystemMapLayout(model, previous?): SystemMapLayout`, `systemMapDetailLevel(scale): SystemMapDetailLevel`.

- [ ] **Step 1: Write failing layout determinism and growth tests**

```ts
it('keeps existing sector coordinates stable when an unrelated sector is appended', () => {
  const baseline = computeSystemMapLayout(createSystemMapModel(snapshot, state));
  const expanded = computeSystemMapLayout(createSystemMapModel(expandedSnapshot, state), baseline);

  for (const sector of baseline.sectors) {
    expect(expanded.nodeById[sector.id]).toEqual(baseline.nodeById[sector.id]);
  }
  expect(expanded.bounds.width).toBeGreaterThanOrEqual(baseline.bounds.width);
  expect(expanded.bounds.height).toBeGreaterThanOrEqual(baseline.bounds.height);
});

it('uses a second ring after six sectors', () => {
  const layout = computeSystemMapLayout(modelWithSevenSectors);
  expect(new Set(layout.sectors.map((sector) => sector.ring))).toEqual(new Set([0, 1]));
});
```

- [ ] **Step 2: Run the new test and confirm the module is missing**

Run: `npx vitest run tests/unit/system-map-layout.test.ts`

Expected: FAIL because `system-map-layout.ts` does not exist.

- [ ] **Step 3: Define the layout contract**

```ts
export type SystemMapDetailLevel = 'overview' | 'branches' | 'details';

export interface SystemMapLayoutNode {
  readonly id: string;
  readonly kind: SystemMapNodeKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly sectorId?: string;
  readonly repositoryId?: string;
}

export interface SystemMapLayout {
  readonly nodeById: Readonly<Record<string, SystemMapLayoutNode>>;
  readonly sectors: readonly (SystemMapLayoutNode & { readonly ring: number })[];
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export const SYSTEM_MAP_BRANCH_SCALE = 0.78;
export const SYSTEM_MAP_DETAIL_SCALE = 1.35;

export function systemMapDetailLevel(scale: number): SystemMapDetailLevel {
  if (scale < SYSTEM_MAP_BRANCH_SCALE) return 'overview';
  if (scale < SYSTEM_MAP_DETAIL_SCALE) return 'branches';
  return 'details';
}
```

- [ ] **Step 4: Implement stable rings, repository lanes, and child clusters**

Sort ids with ordinal string comparison. Place up to six sector anchors on ring zero and additional sectors on outer rings. Reuse an existing sector coordinate from `previous.nodeById` before assigning a free slot. Place repositories along the sector's outward lane and group child entities by type in this exact order: `module`, `artifact`, `file`, `pullRequest`, `issue`, `commit`, `activityBucket`.

World bounds must include node width and height plus 120 logical pixels of padding on every side.

- [ ] **Step 5: Add full-coverage and repeatability assertions**

```ts
it('assigns one finite coordinate to every model node', () => {
  const model = createSystemMapModel(snapshot, state);
  const first = computeSystemMapLayout(model);
  const second = computeSystemMapLayout(model);
  expect(first).toEqual(second);
  expect(Object.keys(first.nodeById)).toHaveLength(model.nodes.length);
  expect(Object.values(first.nodeById).every((node) =>
    Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true);
});
```

- [ ] **Step 6: Run the layout tests**

Run: `npx vitest run tests/unit/system-map-layout.test.ts`

Expected: PASS for deterministic layout, second-ring growth, and all-node coverage.

---

### Task 3: Implement camera math and the `GraphView` adapter

**Files:**
- Create: `src/renderer/modes/system-map-camera.ts`
- Create: `tests/unit/system-map-camera.test.ts`

**Interfaces:**
- Consumes: `SystemMapLayout`, viewport size, optional `SystemMapCameraSnapshot`, camera/detail callbacks.
- Produces: `SystemMapGraphView implements GraphView`, plus pure `fitSystemMapCamera`, `zoomSystemMapCameraAt`, and `clampSystemMapCamera` functions.

- [ ] **Step 1: Write failing pure camera tests**

```ts
it('zooms toward the pointer without moving the pointed world coordinate', () => {
  const before = { x: 100, y: 50, scale: 0.8, userControlled: false };
  const after = zoomSystemMapCameraAt(before, 1.25, { x: 420, y: 260 });
  expect((420 - before.x) / before.scale).toBeCloseTo((420 - after.x) / after.scale, 6);
  expect((260 - before.y) / before.scale).toBeCloseTo((260 - after.y) / after.scale, 6);
  expect(after.userControlled).toBe(true);
});

it('fits the complete world bounds inside the viewport', () => {
  expect(fitSystemMapCamera(
    { x: -100, y: -100, width: 2000, height: 1200 },
    { width: 1200, height: 720 },
  )).toMatchObject({ scale: 0.52, userControlled: false });
});
```

- [ ] **Step 2: Run the focused test and confirm the module is missing**

Run: `npx vitest run tests/unit/system-map-camera.test.ts`

Expected: FAIL because `system-map-camera.ts` does not exist.

- [ ] **Step 3: Define camera state and bounds**

```ts
export interface SystemMapCameraSnapshot {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly userControlled: boolean;
  readonly focusedEntityId?: string;
}

export const SYSTEM_MAP_MIN_SCALE = 0.24;
export const SYSTEM_MAP_MAX_SCALE = 2.6;
```

`fitSystemMapCamera` uses 48 screen pixels of padding and clamps the resulting scale. `zoomSystemMapCameraAt` clamps the target scale and preserves the pointer's world coordinate. `clampSystemMapCamera` must keep at least 15% of the world bounds visible.

- [ ] **Step 4: Implement `SystemMapGraphView`**

```ts
export interface SystemMapGraphViewOptions {
  readonly reducedMotion: boolean;
  readonly initialCamera?: SystemMapCameraSnapshot;
  readonly onCameraRatioChange?: (ratio: number) => void;
  readonly onCameraStateChange?: (state: SystemMapCameraSnapshot) => void;
  readonly onDetailLevelChange?: (level: SystemMapDetailLevel) => void;
}

export class SystemMapGraphView implements GraphView {
  mount(container: HTMLElement): void;
  setLayout(layout: SystemMapLayout, generation: number): void;
  setVisibility(nodeIds: ReadonlySet<string>): void;
  setInteraction(state: GraphInteractionState): void;
  setEffectsState(state: GraphEffectsState): void;
  setPrioritizedLabels(nodeIds?: PrioritizedLabelIds): void;
  transitionTo(layout: LayoutName, reducedMotion: boolean, observer?: LayoutTransitionObserver): Promise<void>;
  focusEntity(id: string): Promise<void>;
  fit(): Promise<void>;
  zoomBy(factor: number): Promise<void>;
  reset(): Promise<void>;
  destroy(): void;
}
```

The mounted container must contain `[data-system-map-world]`. Apply `translate(xpx, ypx) scale(scale)` directly to that element inside one `requestAnimationFrame`. Emit `onCameraRatioChange(1 / scale)` so the existing `Math.round(100 / cameraRatio)` label remains correct.

- [ ] **Step 5: Add fit, focus, threshold, and clamp tests**

```ts
expect(systemMapDetailLevel(0.6)).toBe('overview');
expect(systemMapDetailLevel(0.9)).toBe('branches');
expect(systemMapDetailLevel(1.7)).toBe('details');
expect(clampSystemMapCamera({ ...camera, scale: 99 }, bounds).scale).toBe(2.6);
```

- [ ] **Step 6: Run camera tests and typecheck**

Run: `npx vitest run tests/unit/system-map-camera.test.ts && npx tsc --noEmit`

Expected: PASS with no TypeScript errors.

---

### Task 4: Render the semantic topology and connect Explorer state

**Files:**
- Modify: `src/renderer/modes/SystemMapDiagram.tsx`
- Modify: `src/renderer/modes/SystemMapDiagram.module.css`
- Modify: `src/renderer/modes/BlueprintView.tsx`
- Modify: `src/renderer/modes/BlueprintView.module.css`
- Modify: `tests/unit/system-map-view.test.ts`

**Interfaces:**
- Consumes: `SystemMapModel`, `SystemMapLayout`, `SystemMapDetailLevel`, `SystemMapGraphView`, and `ExplorerStore`.
- Produces: `[data-system-map-diagram]`, `[data-system-map-world]`, semantic-level attributes, accessible selectable nodes, and relationship paths.

- [ ] **Step 1: Write failing markup expectations**

```ts
expect(markup).toContain('data-system-map-detail="overview"');
expect(markup).toContain('data-system-map-world="true"');
expect(markup).toContain('data-system-node-type="domain"');
expect(markup).toContain('data-system-node-type="repository"');
expect(markup).toContain('79 entities');
expect(markup).toContain('83 relationships');
expect(markup).not.toContain('github-memory-graph');
```

- [ ] **Step 2: Run the focused view tests and confirm failure**

Run: `npx vitest run tests/unit/system-map-view.test.ts`

Expected: FAIL because the current diagram has only four fixed cards and no camera world.

- [ ] **Step 3: Render one transformable world**

`SystemMapDiagram` receives these props:

```ts
export interface SystemMapDiagramProps {
  readonly model: SystemMapModel;
  readonly layout: SystemMapLayout;
  readonly detailLevel: SystemMapDetailLevel;
  readonly store: ExplorerStore;
  readonly view: SystemMapGraphView;
}
```

Render infrastructure paths first, then nodes in `core`, `sector`, `repository`, `entity` order. Every selectable SVG group uses `role="button"`, `tabIndex={0}`, `aria-label`, click, pointer-enter/leave, double-click focus, and Enter/Space activation. Use stable ids for path endpoints and do not render invalid relationships.

- [ ] **Step 4: Implement semantic-level CSS without removing real detail nodes**

At `data-system-map-detail='overview'`, detail entities remain in markup but use `visibility: hidden; pointer-events: none`. At `branches`, repositories and prioritized labels are visible. At `details`, all entity marks and valid relationships are visible; non-prioritized text may be hidden by a deterministic label-density class, but selected, hovered, pinned, and temporary-reveal labels must stay visible.

- [ ] **Step 5: Wire camera lifecycle in `BlueprintView`**

Create `SystemMapGraphView` once per mount, call `view.mount(container)` after the root ref is available, call `view.setLayout(layout, snapshotGeneration)` when layout changes, and bridge selection/hover/visibility. Publish `onReady(view)` instead of `onReady(null)` and destroy on unmount.

Keep the existing renderer-ready and layout-settled boundaries, but report the initial fit duration and honor reduced motion.

- [ ] **Step 6: Run focused tests and renderer typecheck**

Run: `npx vitest run tests/unit/system-map-model.test.ts tests/unit/system-map-layout.test.ts tests/unit/system-map-camera.test.ts tests/unit/system-map-view.test.ts && npx tsc --noEmit`

Expected: PASS.

---

### Task 5: Enable shared controls, keyboard zoom, and session camera persistence

**Files:**
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/components/GraphControls.tsx`
- Create: `tests/e2e/system-map-camera.spec.ts`
- Modify: `tests/e2e/keyboard.spec.ts`
- Modify: `tests/e2e/modes.spec.ts`

**Interfaces:**
- Consumes: `SystemMapCameraSnapshot` from `BlueprintView`.
- Produces: graph controls in System Map and in-session restore through `initialCameraState` / `onCameraStateChange` props.

- [ ] **Step 1: Add failing E2E controls and keyboard tests**

```ts
test('System Map supports shared zoom controls, fit, and keyboard reset', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const zoom = launched.page.locator('output[aria-label="Zoom level"]');
    await expect(launched.page.getByRole('button', { name: 'Zoom in' })).toBeEnabled();
    const initial = await zoom.textContent();
    await launched.page.keyboard.press('+');
    await expect(zoom).not.toHaveText(initial!);
    await launched.page.keyboard.press('0');
    await expect(zoom).toHaveText('100%');
  } finally {
    await closeBuiltApp(launched);
  }
});
```

- [ ] **Step 2: Run the new E2E file and confirm failure**

Run: `npx playwright test tests/e2e/system-map-camera.spec.ts`

Expected: FAIL because System Map controls are currently hidden and `onReady` returns `null`.

- [ ] **Step 3: Show graph controls for System Map**

Remove the `state.mode === 'blueprint' ? null : ...` branch in `App.tsx`. Keep the same `GraphControls` callbacks. Change the fit button accessible name from `Fit atlas` to `Fit graph` and update any matching tests.

- [ ] **Step 4: Persist camera during mode switches**

```ts
const systemMapCameraRef = useRef<SystemMapCameraSnapshot>();

<BlueprintView
  initialCameraState={systemMapCameraRef.current}
  onCameraStateChange={(value) => { systemMapCameraRef.current = value; }}
  // existing props
/>
```

`BlueprintView` passes the initial snapshot into `SystemMapGraphView` and writes state only after a completed camera frame. Snapshot replacement preserves the camera if `userControlled` is true and the focused entity still exists; otherwise it fits the new bounds.

- [ ] **Step 5: Add wheel, drag, double-click focus, and persistence E2E assertions**

Use `[data-system-map-viewport]` for wheel and drag, and a uniquely named repository control for focus. Assert `data-system-map-detail` progresses to `details`, the selected repository reaches the Inspector, and the zoom label is restored after `Control+1` then `Control+2`.

- [ ] **Step 6: Run focused E2E and unit suites**

Run: `npm run build && npx playwright test tests/e2e/system-map-camera.spec.ts tests/e2e/keyboard.spec.ts tests/e2e/modes.spec.ts`

Expected: PASS with System Map controls enabled and no Sigma canvas.

---

### Task 6: Prove five-times growth, density, accessibility, and performance

**Files:**
- Create: `tests/fixtures/system-map-growth.ts`
- Create: `tests/e2e/system-map-growth.spec.ts`
- Modify: `tests/e2e/visual.spec.ts`
- Add snapshots under: `tests/e2e/visual.spec.ts-snapshots/`

**Interfaces:**
- Consumes: `SnapshotV2` bundled fixture.
- Produces: deterministic 5x growth fixture using cloned real-shaped entities with unique ids, domains, repositories, and relationships.

- [ ] **Step 1: Create a deterministic growth-fixture builder**

```ts
export function createSystemMapGrowthSnapshot(base: SnapshotV2, multiplier = 5): SnapshotV2 {
  const clones = Array.from({ length: multiplier - 1 }, (_, batch) => cloneBatch(base, batch + 1));
  return {
    ...base,
    entities: [...base.entities, ...clones.flatMap((clone) => clone.entities)],
    relationships: [...base.relationships, ...clones.flatMap((clone) => clone.relationships)],
  };
}
```

`cloneBatch` prefixes every cloned id and all id references with `growth-${batch}:`, renames cloned domains and repositories with ` · ${batch + 1}`, and keeps all optional metadata from the source. It must not be used by production code.

- [ ] **Step 2: Add growth E2E assertions**

Seed the generated snapshot with existing `seedE2eSnapshots`. Assert all generated sectors are represented, initial detail level is `overview`, `Fit graph` returns all sector bounds inside the viewport, and focus reveals a cloned repository at `details` level.

- [ ] **Step 3: Add accessibility assertions**

Verify domain and repository nodes have unique accessible names, keyboard Enter selects the focused node, Space does not scroll the page, and reduced motion disables transform transitions while leaving controls functional.

- [ ] **Step 4: Add bounded performance evidence**

Measure from renderer-ready to layout-settled with the growth fixture. Require completion under 2,000 ms in the E2E environment and assert no more than one active animation frame after 500 ms idle.

- [ ] **Step 5: Capture three approved visual levels**

Update `tests/e2e/visual.spec.ts` to capture:

- `system-map-overview-win32.png` after Fit;
- `system-map-branches-win32.png` at the repository threshold;
- `system-map-details-signal-platform-win32.png` after focusing `signal-platform`.

Use the existing 1440 by 900 Electron viewport and inspect each image for label collisions, core overlap, clipped controls, and Inspector intrusion.

- [ ] **Step 6: Run growth, accessibility, and visual tests**

Run: `npm run build && npx playwright test tests/e2e/system-map-growth.spec.ts tests/e2e/visual.spec.ts --update-snapshots`

Expected: PASS with reviewed screenshots at all three semantic levels.

---

### Task 7: Full verification, packaging, and independent audit

**Files:**
- Modify only files required by confirmed reviewer or judge findings.
- Rebuild outputs under the existing packaging output convention.

**Interfaces:**
- Produces: verified renderer/build/test evidence, clean reviewer verdict, clean judge verdict, and updated Windows package.

- [ ] **Step 1: Run the complete unit and integration suite**

Run: `npm test`

Expected: all existing and new Vitest tests pass.

- [ ] **Step 2: Run both TypeScript checks and production build**

Run: `npx tsc --noEmit && npm run build:main && npm run build`

Expected: exit code 0 for every command.

- [ ] **Step 3: Run the complete Electron E2E suite**

Run: `npm run test:e2e`

Expected: all existing and new Playwright tests pass with no open browser or Electron processes left by the test harness.

- [ ] **Step 4: Run independent reviewer audit**

Provide the reviewer the approved spec, this plan, every modified file, and fresh test evidence. The reviewer checks data truth, camera correctness, stable growth, accessibility, regressions, performance, and visual fidelity. Fix every confirmed finding and rerun affected tests.

- [ ] **Step 5: Run independent judge audit**

Provide the judge the original user goal, approved spec, implementation plan, complete diff-equivalent file list, reviewer findings and fixes, test output, and screenshots. Repeat audit → fix → verify until the verdict is exactly `Ready` with no open finding.

- [ ] **Step 6: Build and verify Windows artifacts**

Run: `npm run package:dir && npm run package:win`

Expected: packaged directory and NSIS installer complete successfully. Launch the packaged executable, open System Map, verify Fit, zoom, focus, and detail disclosure, and capture the final screenshot.

- [ ] **Step 7: Record the no-Git boundary**

List all changed files and verification outputs in the final handoff. State that no commit or branch was created because the workspace has an empty, invalid `.git` directory.
