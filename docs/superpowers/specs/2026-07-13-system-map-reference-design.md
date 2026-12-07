# System Map Reference Design

## Goal

Replace the generic Sigma-based blueprint rendering with the approved fixed system-topology composition shown by the user. The completed System Map must read as one intentional diagram at a glance, while Orbit Map and Chronicle keep their existing renderers.

## Approved composition

- A large central `MEMORY CORE` hero with the owner name and entity count.
- Four large domain cards in fixed quadrants:
  - upper-left: `GHOST / GLC`, orange;
  - lower-left: `AI / MEMORY`, green;
  - upper-right: `TRADING`, cyan;
  - lower-right: `PRODUCTS`, magenta.
- Orthogonal branch-colored cables from each domain card into the core.
- Two supporting module chips below GHOST and Trading, populated from real snapshot labels.
- A dark technical grid, registration marks, connector dots, and the caption `LIVE SYSTEM TOPOLOGY · CONNECTOR-CONFIRMED`.

## Architecture

`BlueprintView` owns a dedicated `SystemMapDiagram` DOM/SVG renderer. SVG renders the grid decoration and orthogonal cable paths; semantic HTML buttons render the core, domain cards, and module chips. No Sigma canvas, Pixi effects layer, camera, or Sigma hover/highlight renderer is mounted in System Map.

The diagram consumes the existing immutable snapshot and ExplorerStore. It resolves domains and repository labels from real data, clicks select the corresponding entity in the shared store, hover updates shared hover state, and selected entities receive a branch-colored outline without changing geometry.

## Responsive behavior

The diagram uses a 1000 by 660 logical coordinate system with `preserveAspectRatio="xMidYMid meet"`. At narrow windows, the complete topology scales down as one composition instead of reflowing into a generic card grid. The app shell, inspector, navigation, source state, and Chronicle behavior remain unchanged.

## Regression requirements

- Selecting `fatalatra` must never create a white Sigma diamond over the core.
- System Map markup must contain no `.github-memory-graph`, `data-graph-mode="blueprint"`, or Sigma canvas.
- The four cards, core, cable paths, real subtitles, module chips, and topology caption must render deterministically.
- Domain and core controls must remain keyboard-accessible.
- Existing Orbit Map, Chronicle, shared selection, filters, and inspector tests must remain green.

## Verification

Run unit tests, renderer and Electron typechecks, production build, System Map E2E selection tests, the full Electron suite, and a 1440 by 900 screenshot comparison against the approved reference. Package only after independent reviewer and judge verdicts are `Ready`.
