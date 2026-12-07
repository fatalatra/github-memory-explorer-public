# Current System Map architecture audit

Scope: read-only inspection of the dedicated System Map renderer, layout, camera, parent React wiring, and focused tests. No production or test files were changed.

## Executive finding

The reported displacement is architectural, not a one-line offset bug. The approved view was a fixed 1000×660 central-core/four-quadrant composition with orthogonal cables and no camera (`docs/superpowers/specs/2026-07-13-system-map-reference-design.md:5-27`). The current implementation replaced it with an alphabetically ordered radial graph, renders all 79 entities into a transformable HTML/SVG world, and drives it with a camera. Patching positions or CSS margins will not restore the approved composition or remove the performance failure mode.

## Root causes, ranked by impact

### 1. Critical — the approved composition was replaced, not extended

- Sectors are sorted alphabetically (`src/renderer/modes/system-map-model.ts:164-175`) and assigned by index around an ellipse starting at 12 o'clock (`src/renderer/modes/system-map-layout.ts:43-46,91-96`). For the tested order `AI / Memory, GHOST / GLC, Products, Trading` (`tests/unit/system-map-model.test.ts:14-18`), that produces top/right/bottom/left—not approved upper-left/lower-left/upper-right/lower-right.
- Every repository is placed at `sector.x + 240` (`src/renderer/modes/system-map-layout.ts:128-143`), irrespective of which side of the core its sector occupies. Thus all branches grow rightward: right-side sectors expand farther right, while left-side repositories grow back toward/through the core. Children also grow only right/down (`src/renderer/modes/system-map-layout.ts:146-171`). This is the direct source of the lopsided, overlapping topology.
- Paths are cubic Béziers (`src/renderer/modes/SystemMapDiagram.tsx:53-63,192-198`), whereas the approved visual requires orthogonal branch-colored cables (`docs/superpowers/specs/2026-07-13-system-map-reference-design.md:15-17`).
- `fitBounds` deliberately excludes repositories and children (`src/renderer/modes/system-map-layout.ts:174-186`), and `fit()` uses that reduced box (`src/renderer/modes/system-map-camera.ts:222-225`). The initial frame therefore centers only core/sectors while branches can sit outside or against the viewport edge. The test explicitly blesses this mismatch (`tests/unit/system-map-layout.test.ts:75-81`).

The camera equations themselves consistently compensate for the world's `bounds.x/y` offset (`src/renderer/modes/SystemMapDiagram.tsx:16-23,155-163`; `src/renderer/modes/system-map-camera.ts:52-65`); there is no separate sign-error explanation. The bad frame originates in layout geometry and the intentionally partial fit box.

**Required replacement:** delete the ring/one-way-lane algorithm as the overview layout. Restore an explicit canonical four-slot layout and 1000×660 `xMidYMid meet` composition. If full semantic detail remains wanted, expose it as drill-down/expanded sector content, not as the geometry governing the approved overview.

### 2. Critical — background and topology live on different camera planes

- The viewport's technical grid/radial background is painted on stationary `.root` (`src/renderer/modes/SystemMapDiagram.module.css:1-18`) and another stationary parent background exists in `src/renderer/modes/BlueprintView.module.css:14-21`.
- The moving `.world` contains its own opaque-ish `<rect>` field and two-axis grid (`src/renderer/modes/SystemMapDiagram.tsx:155-182`; `src/renderer/modes/SystemMapDiagram.module.css:66-82`) and receives camera transforms (`src/renderer/modes/system-map-camera.ts:311-326`). Panning therefore moves a rectangular field, cables, and nodes over a separate fixed grid. The user is seeing exactly what the DOM defines.

**Required replacement:** use one visual plane. For the restored fixed view, remove the camera/world field and render grid, cables, and controls in one aspect-ratio-preserved composition. If pan/zoom is retained for drill-down, put its grid/field inside that same transformed world and remove the duplicate stationary grid.

### 3. High — input events escape the RAF boundary and cause stutter

- Wheel and drag call `#apply()` for every event (`src/renderer/modes/system-map-camera.ts:271-305`). Before the scheduled frame, `#apply()` invokes camera callbacks (`src/renderer/modes/system-map-camera.ts:311-316`). The ratio callback reaches top-level React state (`src/renderer/App.tsx:373,950-952`), so each wheel delta can rerender `App`, `BlueprintView`, and the non-memoized diagram before the CSS transform is applied at `src/renderer/modes/system-map-camera.ts:319`.
- The camera also invokes the React detail setter from every completed frame (`src/renderer/modes/BlueprintView.tsx:71-82`; `src/renderer/modes/system-map-camera.ts:320-326`). React may bail out when the value is unchanged, but the call still crosses the renderer boundary.
- Hover handlers update the shared store (`src/renderer/modes/SystemMapDiagram.tsx:111-115`). Both `App` and `BlueprintView` subscribe to the whole store (`src/renderer/App.tsx:407-411`; `src/renderer/modes/BlueprintView.tsx:58-65`), rebuilding the model and layout on hover. Layout then scans all nodes for every entity (`src/renderer/modes/system-map-layout.ts:146-160`, quadratic) and calls `setLayout`; when the camera is not user-controlled, every such state-only rebuild triggers another `fit()` (`src/renderer/modes/system-map-camera.ts:160-168`).

**Required replacement:** remove per-event React camera state propagation. Apply transform and cache camera state inside one RAF; publish zoom UI only once per frame and semantic state only on threshold changes. Split structural layout from interaction state so hover/selection never recomputes coordinates or refits.

### 4. High — the renderer pays for the complete graph even in overview

- All relationships are iterated and all nodes are rendered on every diagram render (`src/renderer/modes/SystemMapDiagram.tsx:134-137,183-205`). Overview merely hides entity buttons with CSS (`src/renderer/modes/SystemMapDiagram.module.css:143-147`); it does not avoid DOM creation/reconciliation.
- Repository child counts rescan all nodes (`src/renderer/modes/SystemMapDiagram.tsx:32-34,80-87`), and sector lookups are repeated per card (`src/renderer/modes/SystemMapDiagram.tsx:121-123`).
- The moving world combines many shadowed HTML cards (`src/renderer/modes/SystemMapDiagram.module.css:101-138`) with an SVG Gaussian-blur filter over the cable group (`src/renderer/modes/SystemMapDiagram.tsx:172-183`). Scaling this large mixed DOM/SVG layer increases paint/composite work and visually shrinks the 260×170 core (`src/renderer/modes/system-map-layout.ts:36-40`) instead of preserving it as a hero.

**Required replacement:** overview should materialize only core, four sectors, and approved support chips. Precompute counts/maps once. A detail renderer should be separately optimized/virtualized and must not share the overview's DOM tree or full-group blur.

## Why green tests do not contradict the report

Focused verification produced 13/13 passing Vitest tests. The camera/growth Playwright set passed 5/5 once; a fresh repeat had one Electron worker crash (`3221226505`) before the pan/zoom test ran, and that isolated test then passed 1/1. This is harness instability, not evidence for a specific UI root cause. More importantly, the test titled “approved fixed topology” asserts only marker strings and absence of Sigma (`tests/unit/system-map-view.test.ts:16-42`), not quadrant coordinates, cable shape, core size, or background unity. Camera E2E checks only attribute changes (`tests/e2e/system-map-camera.spec.ts:38-53`), and growth E2E checks counts/detail mode (`tests/e2e/system-map-growth.spec.ts:13-29`). The five-second frame/long-task workload targets only the Galaxy `.github-memory-graph` (`tests/e2e/performance.spec.ts:108-190`); System Map gets only a settle/no-canvas check (`tests/e2e/performance.spec.ts:226-244`). The current visual snapshot therefore protects the displaced implementation rather than the user's approved reference.

## Bottom line

Do not tune offsets, add more clamps, or micro-optimize the current ring. Replace the overview geometry and visual-plane architecture first; then isolate detail rendering and camera updates from React. Those changes address all reported symptoms at their source.
