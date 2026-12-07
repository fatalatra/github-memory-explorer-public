# Semantic-Zoom System Map Design

## Goal

Turn the approved System Map into a scalable, information-dense topology browser. It must preserve the stable `MEMORY CORE` and colored sector-bus visual language while behaving like an Obsidian graph: pan, zoom-to-cursor, fit, focus, and progressive disclosure of real snapshot detail.

The bundled snapshot currently contains 79 entities and 83 relationships. The close view must make that complete real topology available, which is approximately twenty times the information shown by the current nine primary System Map controls. No repository, artifact, activity, status, or count may be invented to fill the screen.

## Approved visual model

- `MEMORY CORE` stays the stable center and visual anchor.
- Every real domain becomes a colored sector hub connected to the core by one main bus.
- Repositories and other branch anchors sit within their sector rather than connecting independently to the core.
- Activity buckets, commits, pull requests, and artifacts appear inside the relevant repository branch as the camera moves closer.
- Relationship paths use the source sector color for primary structure and a restrained neutral treatment for secondary links.
- New domains and repositories receive deterministic positions without reshuffling existing sectors unnecessarily.
- The technical grid, connector glow, branch colors, and dark System Map identity remain consistent with the approved reference.

## Camera and scaling behavior

The System Map owns a dedicated camera instead of returning `null` to the shared graph controls.

- Mouse or trackpad wheel zooms toward the pointer.
- Pointer drag pans the world canvas.
- `+`, `-`, `Fit`, keyboard `+`, `-`, and `0` control the System Map through the existing `GraphControls` and `GraphView` contract.
- Double-clicking a domain or repository focuses it at the first useful detail level.
- Selecting an entity keeps the shared Inspector and selection state synchronized.
- Initial entry and structural snapshot changes run `Fit` automatically.
- After the user pans or zooms, refreshes preserve the camera when the current focus still exists. The map must not fight manual navigation.
- Camera ratio and focus persist while switching away from and back to System Map during the same app session.
- Zoom is bounded so the whole graph cannot disappear into an unusable scale.

## Semantic zoom levels

Thresholds are based on the dedicated camera scale and may be tuned during visual verification, but their content contract is fixed.

### Overview

At fit and distant scales, show:

- Memory Core;
- all domain sector hubs;
- one bus per domain;
- entity and relationship counts per sector;
- compact repository-density marks without repository labels when labels would collide.

### Branches

At the normal working scale, add:

- every repository label;
- repository-to-domain paths;
- repository counts by child type;
- selected, hovered, pinned, and recent-activity signals;
- labels for prioritized entities even when neighboring labels are suppressed.

### Details

At close scale or after focus, add:

- commits, pull requests, artifacts, and activity buckets from the snapshot;
- relationship paths and relationship-type cues;
- compact metadata such as timestamps, SHA fragments, paths, and evidence state when present;
- the complete selected neighborhood without hiding entities solely because of density.

The renderer may suppress non-prioritized labels to avoid collisions, but it must not remove real nodes from the detail level. Selection, hover, search reveal, and structural scope always take priority over density suppression.

## Deterministic growth layout

Layout is hierarchical and deterministic rather than force-directed.

1. Domains are ordered by stable domain identity and assigned to sector slots around the core.
2. Up to six sectors use one ring. Additional sectors use successive outer rings.
3. Repositories are assigned to lanes inside their domain sector by stable repository identity.
4. Child entities are arranged around their repository anchor by type and timestamp.
5. Existing sector and repository coordinates are reused when a refreshed snapshot adds unrelated entities.

This keeps the mental map stable while allowing five times more branches or substantially larger snapshots. `Fit` computes bounds from the materialized layout, so the graph automatically zooms out as it grows.

## Architecture

### `system-map-model.ts`

Replace the fixed four-definition model with a real snapshot-derived hierarchy:

- owner/core;
- dynamic domain sectors;
- repositories per domain;
- child entities per repository;
- visible relationships and per-sector counts;
- selected, hovered, pinned, scoped, and prioritized state.

The model remains immutable and deterministic. It contains data and logical coordinates, not DOM state.

### `system-map-layout.ts`

Add a pure layout module that assigns sector, repository, and child coordinates and returns complete world bounds. It accepts the previous layout as an optional stability hint but never reads the DOM.

### `system-map-camera.ts`

Add a camera controller implementing the shared `GraphView` operations used by the app: `fit`, `zoomBy`, `reset`, `focusEntity`, interaction updates, visibility updates, and destruction. Renderer-specific no-op methods remain explicit and tested. The controller emits camera ratio changes so existing zoom UI and keyboard shortcuts work.

### `SystemMapDiagram.tsx`

Render one transformable SVG world containing structural paths, semantic nodes, labels, and metadata marks. Keep buttons or equivalent keyboard-accessible controls for selectable entities. Pointer events feed the camera controller; clicks and hover feed `ExplorerStore`.

### `BlueprintView.tsx` and `App.tsx`

`BlueprintView` creates and publishes the System Map camera through `onReady`. `App` shows the existing graph controls in System Map and routes keyboard zoom and focus actions through the same `GraphView` reference used by Orbit Map.

## Data flow

1. Snapshot or Explorer state changes.
2. `createSystemMapModel` derives the real hierarchy and priority state.
3. `computeSystemMapLayout` assigns deterministic coordinates and bounds.
4. `SystemMapDiagram` renders the current semantic level from camera scale.
5. Camera events update the world transform and semantic level without mutating snapshot data.
6. Selection and hover update `ExplorerStore`; Inspector and other modes receive the same state.
7. A snapshot refresh reconciles IDs, reuses stable coordinates, and auto-fits only when structural bounds changed and the user has not established a manual camera.

## Accessibility and reduced motion

- All selectable domain and repository nodes are keyboard reachable with meaningful accessible names.
- Child entities remain reachable through the existing Node Browser and Inspector even when collision rules hide their label.
- Focus styling is visible and uses the entity sector color plus shape/outline, not color alone.
- Reduced-motion mode disables animated camera interpolation and glow movement while preserving pan, zoom, and semantic-level changes.
- The live region announces the focused entity and active detail level without announcing every camera frame.

## Error and empty-state behavior

- Missing owner data produces the existing product error boundary rather than a partially initialized camera.
- Entities without a valid domain or repository parent go into a deterministic `UNASSIGNED` sector; they are never dropped.
- Relationships whose endpoints are absent are ignored by the renderer and reported by model diagnostics.
- A domain with no repositories remains visible with a zero count.
- A filtered result with no visible entities continues to use the existing filtered-empty state.

## Performance requirements

- The bundled 79-entity, 83-relationship snapshot must render and interact without a continuous animation loop.
- Pan and zoom update one SVG world transform per animation frame; React state must not update for every pointer event.
- Semantic-level transitions update only when a zoom threshold is crossed.
- The renderer must remain usable at five times the bundled entity count and must avoid quadratic label or relationship work.
- Expensive glow or metadata marks may degrade by effects quality tier, but structural nodes, selection, and real counts remain intact.

## Verification

### Unit

- Dynamic hierarchy uses all 79 bundled entities and all valid relationships.
- Layout is deterministic and stable when unrelated entities are appended.
- Ring growth, world bounds, semantic thresholds, camera clamping, zoom-to-cursor, fit, reset, and focus are covered.
- No entity or count is fabricated.

### Integration and E2E

- System Map exposes a non-null graph view and the shared controls are enabled.
- Wheel zoom, drag pan, `+`, `-`, `0`, `Fit`, and double-click focus work.
- Zoom level changes from overview to branches to details and reveals the expected real labels.
- Selection continues to update Inspector and survives mode switches.
- Snapshot growth auto-fits only under the defined rules.
- Reduced motion, narrow windows, filters, source refresh, and empty states remain valid.
- Orbit Map and Chronicle behavior remain unchanged.

### Visual

- Capture overview, repository, and detail screenshots at 1440 by 900.
- Capture a synthetic five-times-growth fixture to prove automatic scaling and stable sector placement.
- Verify that labels do not overlap the core, sector titles, controls, or Inspector boundary at each level.

## Out of scope

- Changing snapshot collection or fabricating deeper GitHub data.
- Replacing Orbit Map or Chronicle renderers.
- A free-running force simulation.
- Search, filter, or analytics controls beyond the existing product controls.
- Persisting camera state across app restarts in the first release.

## Acceptance criteria

The feature is complete when the approved System Map keeps its visual identity, exposes approximately twenty times more real topology through semantic zoom, remains navigable as the snapshot grows, uses the existing zoom controls and keyboard shortcuts, passes the full unit/E2E/build suite, and receives clean independent reviewer and judge verdicts.
