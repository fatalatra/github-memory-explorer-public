# System Map Reference Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the generic blueprint graph with the approved fixed System Map composition.

**Architecture:** Add a focused model plus a dedicated SVG/DOM diagram and make `BlueprintView` render it directly. Remove the now-unused blueprint Sigma decoration path so selection can never surface a generic hover node above the core.

**Tech Stack:** React 19, TypeScript, CSS Modules, inline SVG, Vitest, Playwright Electron.

## Global Constraints

- Preserve internal layout key `blueprint` and user-facing label `System Map`.
- Use real snapshot entities; do not invent repository counts or statuses.
- Keep Orbit Map and Chronicle behavior unchanged.
- No Sigma/Pixi canvas may mount inside System Map.
- The repository has no usable Git history, so commit steps are replaced by explicit verification checkpoints.

---

### Task 1: Lock the dedicated System Map contract

**Files:**
- Modify: `tests/unit/system-map-view.test.ts`
- Create: `src/renderer/modes/system-map-model.ts`

**Interfaces:**
- Produces: `createSystemMapModel(snapshot, state): SystemMapModel` with owner, four branch records, two support modules per supported branch, and selected state.

- [ ] Write failing tests that require the four fixed branches, the central core, real repository subtitles, and no Sigma graph markup.
- [ ] Run `npx vitest run tests/unit/system-map-view.test.ts` and confirm the old Sigma view fails the new assertions.
- [ ] Implement the minimal deterministic model and re-run the focused test.

### Task 2: Render the approved topology

**Files:**
- Create: `src/renderer/modes/SystemMapDiagram.tsx`
- Create: `src/renderer/modes/SystemMapDiagram.module.css`
- Modify: `src/renderer/modes/BlueprintView.tsx`
- Modify: `src/renderer/modes/BlueprintView.module.css`

**Interfaces:**
- Consumes: `SystemMapModel`, `ExplorerStore`.
- Produces: accessible `data-system-map-diagram="true"` composition with SVG cables and semantic buttons.

- [ ] Extend the focused test with required labels, cable path markers, module buttons, and core accessibility.
- [ ] Render the 1000 by 660 logical topology with fixed quadrant cards and central core.
- [ ] Wire click and hover into the shared ExplorerStore.
- [ ] Verify the focused test and renderer typecheck.

### Task 3: Remove the obsolete blueprint Sigma path

**Files:**
- Modify: `src/renderer/graph/sigma-graph-view.ts`
- Modify: `src/renderer/graph/draw-atlas-node-hover.ts`
- Delete: `src/renderer/graph/system-reactor-layer.ts`
- Delete: `tests/unit/system-reactor-layer.test.ts`
- Modify: `tests/e2e/modes.spec.ts`

**Interfaces:**
- System Map calls `onReady(null)` and emits settled renderer callbacks without creating a GraphView.

- [ ] Add an E2E assertion that selecting the owner in System Map leaves exactly zero Sigma canvases in the System Map region.
- [ ] Remove blueprint-only Sigma layer creation and hover renderer code.
- [ ] Run focused unit and E2E tests.

### Task 4: Visual and release verification

**Files:**
- Modify: `tests/e2e/visual.spec.ts`
- Update: `tests/e2e/visual.spec.ts-snapshots/system-map-selected-signal-platform-win32.png`

**Interfaces:**
- Produces: verified 1440 by 900 System Map screenshot and packaged Windows artifacts.

- [ ] Run `npm test`, both TypeScript typechecks, and `npm run build`.
- [ ] Run all 81 Electron E2E tests and inspect the System Map screenshot against the approved reference.
- [ ] Run independent reviewer and judge gates; fix every confirmed finding.
- [ ] Rebuild installer and portable package, launch the packaged EXE, and capture final evidence.
