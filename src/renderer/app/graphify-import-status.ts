import type { GraphifyFileChangedEvent, GraphifyImportStats } from '../../shared/contracts';

/**
 * Presentation logic for the Graphify import entry point (command palette
 * action + Source & recovery button). Kept renderer-pure so the status copy
 * is unit-testable without Electron.
 */

export type GraphifyDialogPick =
  | { readonly kind: 'selected'; readonly filePath: string }
  | { readonly kind: 'cancelled' };

/** Dialog cancel resolves `undefined`; defensive against empty/blank paths. */
export function resolveGraphifyDialogPick(filePath: string | null | undefined): GraphifyDialogPick {
  return typeof filePath === 'string' && filePath.trim().length > 0
    ? { kind: 'selected', filePath }
    : { kind: 'cancelled' };
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** One-line status-bar summary of a successful import. */
export function formatGraphifyImportStats(stats: GraphifyImportStats): string {
  const imported = `Imported ${pluralize(stats.nodes, 'node', 'nodes')}`
    + ` and ${pluralize(stats.edges, 'edge', 'edges')}`;
  const skippedTotal = stats.skipped.nodes + stats.skipped.edges;
  if (skippedTotal === 0) return `${imported} (nothing skipped)`;
  return `${imported} (skipped ${pluralize(stats.skipped.nodes, 'node', 'nodes')}`
    + ` and ${pluralize(stats.skipped.edges, 'edge', 'edges')})`;
}

/** Maps an IPC/service rejection to a clear user-facing status message. */
export function graphifyImportErrorMessage(error: unknown): string {
  const detail = error instanceof Error && error.message.trim().length > 0
    ? error.message
    : 'unknown error';
  return `Graphify import failed: ${detail}`;
}

/**
 * Status line when the watcher reports that the imported graph file changed on
 * disk (P2.5). The re-import itself is always a user decision via the palette.
 */
export function formatGraphifyFileChangedStatus(_event: GraphifyFileChangedEvent): string {
  return 'Graphify file changed on disk — re-import?';
}
