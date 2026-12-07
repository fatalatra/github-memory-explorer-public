# Startup GitHub Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Start one GitHub refresh automatically after each launch while rendering the last-known-good snapshot immediately and preserving the existing manual refresh path.

**Architecture:** Reuse `App.tsx`'s existing `refreshSnapshot` operation coordinator and `DesktopApi.refresh()` bridge. Add a launch-only trigger after the existing initial `loadSnapshot()` promise settles; the existing `StatusBar` already renders `SnapshotV2.generatedAt`, so no duplicate freshness formatter is needed. Do not add a timer, service, scheduler, new credential store, or new GitHub API path.

**Tech Stack:** React + TypeScript renderer, Electron IPC preload bridge, Vitest unit tests, Playwright Electron E2E tests.

## Global Constraints

- Project: `GitHub Memory Explorer` at `C:\Users\Win11\Documents\Codex\2026-07-10\visualize-plugin-visualize-openai-bundled-turn\apps\github-memory-explorer`.
- Render the local snapshot before waiting for GitHub.
- Trigger exactly one startup refresh per process launch.
- Reuse the existing `DesktopApi.refresh()` / `RefreshOrchestrator` path.
- Preserve last-known-good data on failed or cancelled refreshes.
- Accept partial snapshots and expose partial coverage honestly.
- Keep manual refresh available and prevent concurrent refresh operations.
- No periodic refresh, closed-app refresh, Windows Task Scheduler, service, tray process, or expanded GitHub scope.
- Do not persist credentials or raw GitHub responses.
- The workspace `.git` root is not usable for commits; record verification without attempting a destructive repository repair.

---

### Task 1: Lock the existing rendered-snapshot status contract

**Files:**
- Modify: `src/renderer/components/StatusBar.tsx` to export its existing timestamp formatter for a direct unit test.
- Test: `tests/unit/status-bar.test.ts` and existing `tests/e2e/launch.spec.ts`.

**Interfaces:**
- Consumes: `SnapshotV2.generatedAt`, existing `refreshStatus`, `refreshProgress`, and `StatusBar`.
- Produces: evidence that the rendered snapshot timestamp remains visible independently from the latest refresh outcome.

- [ ] **Step 1: Write the failing status test**

Export the existing timestamp formatter and test the rendered-data timestamp contract without adding a UI-test dependency:

```ts
import { describe, expect, it } from 'vitest';
import { formatUpdatedAt } from '../../src/renderer/components/StatusBar';

describe('snapshot freshness status', () => {
  it('keeps the generated timestamp in the rendered status bar contract', () => {
    expect(formatUpdatedAt('2026-07-13T12:34:56.000Z')).toMatch(/^Updated Jul 13/u);
    expect(formatUpdatedAt('not-a-date')).toBe('Updated time unavailable');
  });
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npx vitest run tests/unit/status-bar.test.ts`

Expected: FAIL if the status bar no longer exposes the generated timestamp.

- [ ] **Step 3: Preserve the existing timestamp and status semantics**

Keep `StatusBar`'s `generatedAt={snapshot.generatedAt}` binding unchanged. If copy is adjusted, retain `role="status"`, the existing `Updated …` timestamp, and the separate `Refresh status` output. Do not claim “live” when the latest refresh failed.

- [ ] **Step 4: Run the focused test and typecheck**

Run: `npx vitest run tests/unit/status-bar.test.ts && npx tsc --noEmit`

Expected: the status test passes and TypeScript exits 0.

---

### Task 2: Trigger one background refresh after initial load

**Files:**
- Modify: `src/renderer/App.tsx` initial `loadSnapshot` effect and refresh callback dependencies.
- Test: `tests/unit/app-startup-refresh.test.ts` and existing `tests/e2e/launch.spec.ts`.

**Interfaces:**
- Consumes: `refreshSnapshot`, `beginSnapshotOperation`, `finishSnapshotOperation`, `acceptSnapshot`, `window.desktopApi.loadSnapshot`, and `window.desktopApi.refresh`.
- Produces: one launch-only trigger that runs after the initial load promise settles, never blocks rendering, and cannot overlap a manual refresh.

- [ ] **Step 1: Write the failing unit test for startup ordering and exactly-once behavior**

Extract a small testable helper in `src/renderer/app/startup-refresh.ts` that consumes the already-running initial-load promise (it must not call `loadSnapshot` a second time):

```ts
export interface StartupRefreshOptions {
  readonly initialLoad: Promise<unknown>;
  readonly startRefresh: () => void;
  readonly isActive?: () => boolean;
}

export function runStartupRefresh(options: StartupRefreshOptions): Promise<void> {
  return options.initialLoad
    .catch(() => undefined)
    .then(() => {
      if (options.isActive?.() === false) return;
      options.startRefresh();
    });
}
```

Test that the refresh callback runs once only after `loadSnapshot` resolves, also runs after a rejected load (bundled fallback path), and does not run after deactivation:

```ts
it('starts exactly one refresh after initial load settles', async () => {
  let resolveLoad!: () => void;
  const load = new Promise<void>((resolve) => { resolveLoad = resolve; });
  const start = vi.fn();
  const promise = runStartupRefresh({ initialLoad: load, startRefresh: start });
  expect(start).not.toHaveBeenCalled();
  resolveLoad();
  await promise;
  expect(start).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npx vitest run tests/unit/app-startup-refresh.test.ts`

Expected: FAIL because the helper does not exist.

- [ ] **Step 3: Implement the helper and wire it into App**

Create `src/renderer/app/startup-refresh.ts` with the exact `StartupRefreshOptions` and `runStartupRefresh` contract above. In the existing initial-load `useEffect`, store the one `window.desktopApi.loadSnapshot()` promise, attach the current/fallback handlers to it, then call `runStartupRefresh` with:

```ts
void runStartupRefresh({
  initialLoad: initialSnapshotPromise,
  startRefresh: () => { void refreshSnapshot('startup'); },
  isActive: () => active,
});
```

Refactor `refreshSnapshot` to accept an optional source label (`'startup' | 'manual'`) only for status copy; keep `beginSnapshotOperation` as the concurrency gate. The startup call must not wait for refresh before `setInitialSnapshotLoaded(true)` or first render. On `result.status === 'cancelled'`, do not call `acceptSnapshot`; preserve the rendered snapshot and only update the status.

- [ ] **Step 4: Add E2E startup assertions**

In `tests/e2e/launch.spec.ts`, use the existing deterministic E2E services and assert that after launch the UI first exposes the rendered snapshot, then reaches a terminal startup outcome. Assert that a second manual click while refresh is in progress exposes the existing disabled/busy behavior and does not create two refresh progress streams.

- [ ] **Step 5: Run focused unit/E2E tests**

Run: `npx vitest run tests/unit/app-startup-refresh.test.ts tests/unit/status-bar.test.ts && npx playwright test tests/e2e/launch.spec.ts`

Expected: focused unit tests pass; launch E2E passes with one startup refresh and no concurrent duplicate.

---

### Task 3: Verify complete/partial/failure/cancelled status contracts

**Files:**
- Modify: `src/renderer/App.tsx` only if status transitions need correction.
- Test: `tests/unit/app-startup-refresh.test.ts`, `tests/e2e/launch.spec.ts`.

**Interfaces:**
- Consumes: `RefreshResult.status`, existing deterministic refresh failure controls, and `acceptSnapshot`.
- Produces: evidence that rendered data and status remain consistent for every refresh outcome.

- [ ] **Step 1: Add unit cases for terminal status mapping**

Test the existing status mapping with complete, partial, and cancelled results and assert that failed refreshes do not call `acceptSnapshot`.

- [ ] **Step 2: Add E2E cases for failure and cancellation**

Use `launchBuiltApp({ effectsFailure: ... })` only for renderer effects; for refresh failures use the existing deterministic service hooks or a targeted test double. Assert:

```ts
      await expect(page.locator('output[aria-label="Refresh status"]')).toContainText(/Updated|partial|failed|cancelled/u);
await expect(page.getByRole('region', { name: 'System Map structural view' })).toBeVisible();
```

The graph must remain visible after startup failure/cancellation.

- [ ] **Step 3: Run focused regression checks**

Run: `npx vitest run tests/unit/app-startup-refresh.test.ts && npx playwright test tests/e2e/launch.spec.ts tests/e2e/modes.spec.ts`

Expected: all focused checks pass; existing mode and snapshot reconciliation behavior remains green.

---

### Task 4: Full verification and packaging

**Files:**
- Modify: no production files unless a verification failure identifies a concrete regression.
- Test: existing complete suite.

- [ ] **Step 1: Run typecheck and unit suite**

Run: `npx tsc --noEmit && npm test`

Expected: TypeScript exits 0 and all Vitest files pass.

- [ ] **Step 2: Build and run the complete E2E suite**

Run: `npm run build && npm run test:e2e`

Expected: production build succeeds and all Playwright tests pass.

- [ ] **Step 3: Build Windows artifacts**

Run: `npm run package:dir && npm run package:win`

Expected: `outputs/github-memory-explorer-v2/win-unpacked/` and `outputs/github-memory-explorer-v2/GitHub Memory Explorer Setup.exe` are produced.

- [ ] **Step 4: Run independent reviewer and judge gates**

Reviewer checks the spec, plan, diff, startup ordering, concurrency, stale-data behavior, and tests. Judge receives the reviewer report plus fresh verification evidence and must return `Ready` before the feature is reported complete.

---
