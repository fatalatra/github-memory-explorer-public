import type { GraphExportStats } from '../../shared/contracts';

/**
 * Presentation logic for the git-native graph export entry point (P2.6
 * command palette action). Kept renderer-pure so the status copy is
 * unit-testable without Electron, mirroring graphify-import-status.ts.
 */

/** One-line status-bar summary of a successful export. */
export function formatGraphExportStats(stats: GraphExportStats): string {
  const target = stats.written[0] ?? '.graphify/graph.json';
  return `Exported graph to ${target} (${stats.bytes} bytes)`;
}

/** Maps an IPC/service rejection to a clear user-facing status message. */
export function graphExportErrorMessage(error: unknown): string {
  const detail = error instanceof Error && error.message.trim().length > 0
    ? error.message
    : 'unknown error';
  return `Graph export failed: ${detail}`;
}
