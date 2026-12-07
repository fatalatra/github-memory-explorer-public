# Startup GitHub Refresh Design

## Goal

Keep the GitHub Memory Explorer map current on every application launch while preserving an immediate, usable view from the last-known-good local snapshot. The existing manual refresh remains available; no timer, background service, or Windows Task Scheduler job is introduced.

## Approved behavior

1. The app loads the current local snapshot and renders it immediately.
2. After the initial snapshot is accepted, the app starts exactly one refresh for that process launch.
3. The startup refresh uses the existing `DesktopApi.refresh()` / `RefreshOrchestrator` path, including the existing `gh` authentication, bounded read-only GitHub scope, cancellation, sanitization, and atomic promotion behavior.
4. While refresh is active, the graph remains interactive and the UI reports `Updating GitHub…` plus stage progress when available.
5. On complete refresh, the newly promoted snapshot is accepted through the same path as a manual refresh. Existing selection, filters, structural scope, pins, and System Map camera are reconciled rather than reset.
6. On partial refresh, the new snapshot is accepted and the status reports that coverage is partial. Existing coverage metadata remains authoritative for classes that timed out or failed.
7. On authentication, network, timeout, cancellation, or validation failure, the last-known-good snapshot remains displayed. The UI reports the failed startup refresh without claiming that the map is live.
8. A manual refresh started while startup refresh is active reuses the existing operation coordinator and does not start a second concurrent run. After a failed startup refresh, the user can retry manually.

## Freshness status

The shell exposes a compact source status containing:

- current phase: `Current snapshot`, `Updating GitHub…`, `Updated`, `Updated · partial coverage`, or `Refresh failed; last-known-good snapshot retained`;
- the snapshot `generatedAt` timestamp for the data currently rendered;
- the latest refresh outcome, when different from the rendered snapshot;
- existing source/coverage indicators remain visible and are not replaced by a synthetic “live” claim.

The status is informational. It must not block graph interaction or fabricate freshness when GitHub is unavailable.

## Data flow

```text
loadSnapshot()
  -> acceptSnapshot(current, "Current local snapshot")
  -> render map immediately
  -> startup refreshSnapshot()
       -> existing operation coordinator
       -> DesktopApi.refresh()
       -> acceptSnapshot(result.snapshot, existing source label)
       -> update generatedAt/status/coverage
```

The startup trigger runs only after the initial snapshot load attempt has settled, so a bundled fallback can still be displayed if no local current snapshot exists. It is guarded by the same active-operation token used by the manual button and is invalidated on unmount.

## Error and cancellation rules

- `DesktopApi.refresh()` errors are caught at the existing UI boundary.
- A cancelled run never replaces the rendered snapshot.
- A partial result may replace the rendered snapshot because the orchestrator already preserves last-known-good classes and records coverage state.
- Refresh status is updated only if the operation token is still current, preventing stale completions from overwriting a newer manual operation.
- No credentials or raw GitHub responses are persisted by this change; authentication remains delegated to the existing `gh` CLI boundary.

## Testing

Add or update tests for:

- startup invokes refresh exactly once after the initial snapshot is rendered;
- startup and manual refresh share the operation coordinator and never overlap;
- successful, partial, failed, and cancelled startup outcomes keep the correct snapshot/status contract;
- generated timestamp and coverage status reflect the rendered snapshot;
- existing System Map camera, selection, filters, and scope survive the promoted snapshot;
- existing manual refresh, refresh cancellation, and E2E launch behavior remain green.

## Explicit non-goals

- No periodic refresh while the app remains open.
- No refresh while the app is closed.
- No Windows scheduled task, service, tray process, or always-on network listener.
- No expansion of the existing bounded GitHub read scope.
