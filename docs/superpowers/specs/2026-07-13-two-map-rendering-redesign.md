# Two-map rendering redesign

**Status:** approved visual direction; pending written-spec review
**Date:** 2026-07-13
**Scope:** GitHub Memory Explorer's System Map and Orbit Map only

## Goal

Keep two clear complementary views of the GitHub memory snapshot without visual drift, interaction lag, or a dense graph hairball:

- **System Map** answers: “How is this memory structured?”
- **Orbit Map** answers: “Which areas relate, and what is around this selected area?”

Chronicle is removed from the product navigation and commands. Existing Snapshot V2 files may still contain a legacy `chronicle` layout and must remain readable until an explicit Snapshot V3 migration.

The hard product requirement is a smooth, understandable experience at the real 5,070-entity snapshot and at generated 20k and 50k scale fixtures. Rendering every entity and hiding it with CSS is explicitly out of scope.

## Approved visual composition

### System Map

- A persistent central **MEMORY CORE** anchors the composition.
- The five domain cards occupy deterministic, balanced slots around the core: `AI / Memory`, `Trading`, and `Unsorted` on the left; `GHOST / GLC` and `Products` on the right. The slot assignment remains stable across refreshes.
- Colored orthogonal cables connect the core to each domain. A cable terminates flush at the midpoint of a card's facing edge: no vertical stubs, protruding “sticks”, or asymmetric card edges.
- The overview shows only the core, domain cards, aggregate counts, legend, and at most one structural cable per domain. Repositories appear only after semantic zoom or an explicit focus action.
- The grid, sector fields, cables, cards, labels, and hit areas are one camera-transformed world. The toolbar, search, inspector, legend, and status are screen-space HUD siblings.

### Orbit Map

- A central MEMORY CORE is surrounded by domain planets in a stable radial ring.
- The children of each planet fan outward from that planet as local sun rays. They must not all point in one shared direction.
- At overview, only the core, communities/domain planets, and structural relationships are present. Ordinary entity-to-entity links are hidden.
- At medium zoom, repository planets replace or expand the relevant community. At detail zoom or selection, only the ranked local neighbourhood, its useful labels, and its local edges materialize.
- Every visible planet's drawn shape and its hit target are the same geometry; no detached overlay may make a visually visible edge unclickable.

## Shared architecture

### Source and projection

One Graphology graph remains the identity and relationship source. A renderer-independent, revisioned projection exposes stable IDs, entity type, parent/community, counts, typed position buffers, bounds, visibility tier, and selected/hovered IDs.

Structural snapshot changes increment the projection revision. Layout and community work run in a worker and return `{ revision, positions, bounds, communities }`; a result older than the current revision is discarded. Hover and selection never recompute structural coordinates.

Startup continues to render last-known-good data immediately, refresh once in the background, atomically promote only a sanitized valid snapshot, and retain last-known-good data on refresh failure.

### Camera and interaction contract

Each view has exactly one camera owner and one world-to-screen transform. Wheel zoom is pointer-stable; drag pan, fit/reset, keyboard focus, and direct hit testing share that transform.

Pointer input updates local camera state and the renderer transform in one `requestAnimationFrame` loop. React receives only settled camera state and semantic-threshold crossings, never every wheel or drag event. Grid/background, edges, nodes, labels, and hit testing all use the same transform. HUD controls are never children of the moving world.

### Semantic LOD and budgets

Visibility is a constructed render set, not CSS hiding. Selection, search results, keyboard focus, and an active inspector item are force-visible and receive priority.

| Tier | System Map | Orbit Map | Maximum materialized objects |
| --- | --- | --- | --- |
| Overview | core + five domain cards | core + community/domain planets | 64 nodes, 96 edges, 64 labels |
| Structural | selected domain and repositories | repository/community tier | 250 nodes, 400 edges, 120 labels |
| Focus/detail | selected local neighbourhood | selected local neighbourhood | 600 nodes, 1,000 edges, 180 labels |

When a neighbourhood exceeds its budget, rank by direct relation, selection/search relevance, recency, and degree; show an honest aggregate/“more” affordance rather than silently dropping meaning. During pan/zoom, defer secondary labels and nonessential edges. Restore them after the camera settles. Labels use hysteresis so a small zoom oscillation does not flicker them on and off.

### Renderers

- **System Map:** PixiJS 8. It owns a single stage with world layers for adaptive grid, sector fields, cables, nodes, and labels. The HUD remains outside that world. A spatial index covers exactly the currently displayed IDs for pointer hits.
- **Orbit Map:** Sigma.js 3 + Graphology. Sigma owns WebGL drawing, camera, and picking. Its camera drives the custom background layer; no separate planet overlay or detached hit model is allowed. ForceAtlas2 and Louvain work run in workers.
- `cosmos.gl` is not a production dependency initially. It is an isolated fallback spike only if the packaged 50k Orbit benchmark fails the gates below.

## Error and empty states

- A loading snapshot shows the last valid map plus a non-blocking refresh status; it does not replace the view with a spinner.
- A refresh failure preserves the visible last-known-good snapshot and shows a concise retry status.
- An empty or malformed projection shows an explicit empty/error state with Reset and Refresh actions, never a blank interactive canvas.
- A worker or layout failure preserves the previous valid projection and reports a recoverable status rather than mounting partial geometry.

## Performance and correctness gates

All benchmarks run in the packaged Windows/Electron build with the real 5,070-node snapshot and generated 20k/50k fixtures. The fixtures must preserve realistic domain/repository/skew characteristics rather than only creating uniform random nodes.

| Gate | Requirement |
| --- | --- |
| Initial usable overview | first stable frame within 1.0 s for 5k, 1.5 s for 20k, 2.0 s for 50k |
| Pan and pointer-stable wheel zoom | p95 frame interval at or below 16.7 ms during a 15-second scripted interaction; no long task above 50 ms |
| Input responsiveness | p95 pointer-to-camera-transform latency at or below 32 ms |
| Hit accuracy | 100% of sampled displayed objects are hit-testable; hidden objects are not hit-testable |
| Semantic stability | no label flicker around thresholds; selection and search remain visible across LOD changes |
| Edge discipline | actual renderer counters never exceed the tier budget |
| Camera integrity | grid/background, draw geometry, and hit tests remain aligned through pan, zoom, fit, and reset |
| Refresh resilience | failed auth/network/validation refresh retains the prior valid map |

A gate failure blocks migration of the affected production view. The app may retain the old renderer only behind a temporary internal fallback while the replacement is incomplete; the old renderer cannot remain the default after its replacement misses visual or performance acceptance.

## Migration sequence

1. Add the shared projection, camera, semantic-LOD, and benchmark contracts without changing the visible product default.
2. Build and validate the Pixi System Map overview, then its structural/focus tiers. Remove its legacy DOM/SVG world only after conformance and performance gates pass.
3. Build and validate Sigma Orbit overview, medium tier, local fan-out geometry, and unified hit model. Run the `cosmos.gl` spike only if Sigma fails 50k gates.
4. Remove Chronicle from navigation, commands, shortcuts, effects, tests, and documentation while accepting its legacy Snapshot V2 layout on read.
5. Run real-snapshot and 20k/50k benchmark suites, visual regressions, focused Electron E2E, independent reviewer, and independent judge gates.

## Acceptance criteria

The redesign is complete only when both maps retain the approved composition, pass every performance and correctness gate, use smooth shared-world interaction, and make the next useful level of information obvious without exposing the full graph at once.
