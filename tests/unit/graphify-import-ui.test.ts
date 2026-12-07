import { describe, expect, it } from 'vitest';

import { getAvailableActions } from '../../src/renderer/app/actions';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import {
  formatGraphifyImportStats,
  graphifyImportErrorMessage,
  resolveGraphifyDialogPick,
} from '../../src/renderer/app/graphify-import-status';
import type { GraphifyImportStats } from '../../src/shared/contracts';

function stats(partial: Partial<GraphifyImportStats> = {}): GraphifyImportStats {
  return {
    nodes: 0,
    edges: 0,
    skipped: { nodes: 0, edges: 0 },
    containsAsReferences: 0,
    sanitizedLabels: 0,
    relations: {},
    ...partial,
  };
}

describe('resolveGraphifyDialogPick', () => {
  it('treats dialog cancel and blank values as cancelled', () => {
    expect(resolveGraphifyDialogPick(undefined)).toEqual({ kind: 'cancelled' });
    expect(resolveGraphifyDialogPick(null)).toEqual({ kind: 'cancelled' });
    expect(resolveGraphifyDialogPick('')).toEqual({ kind: 'cancelled' });
    expect(resolveGraphifyDialogPick('   ')).toEqual({ kind: 'cancelled' });
  });

  it('keeps a picked absolute path', () => {
    expect(resolveGraphifyDialogPick('C:\\graphs\\graph.json')).toEqual({
      kind: 'selected',
      filePath: 'C:\\graphs\\graph.json',
    });
  });
});

describe('formatGraphifyImportStats', () => {
  it('summarizes a clean import with singular forms', () => {
    expect(formatGraphifyImportStats(stats({ nodes: 1, edges: 1 })))
      .toBe('Imported 1 node and 1 edge (nothing skipped)');
  });

  it('summarizes an import with skipped entries and plural forms', () => {
    expect(formatGraphifyImportStats(stats({
      nodes: 1310,
      edges: 3113,
      skipped: { nodes: 3, edges: 1 },
    }))).toBe('Imported 1310 nodes and 3113 edges (skipped 3 nodes and 1 edge)');
  });

  it('handles a zero-result import without crashing', () => {
    expect(formatGraphifyImportStats(stats()))
      .toBe('Imported 0 nodes and 0 edges (nothing skipped)');
  });
});

describe('graphifyImportErrorMessage', () => {
  it('surfaces the service error detail', () => {
    expect(graphifyImportErrorMessage(new Error("graphify graph edges live under 'links', not 'edges'")))
      .toBe("Graphify import failed: graphify graph edges live under 'links', not 'edges'");
  });

  it('falls back to a generic detail for empty or non-Error rejections', () => {
    expect(graphifyImportErrorMessage(new Error('   '))).toBe('Graphify import failed: unknown error');
    expect(graphifyImportErrorMessage('boom')).toBe('Graphify import failed: unknown error');
    expect(graphifyImportErrorMessage(undefined)).toBe('Graphify import failed: unknown error');
  });
});

describe('import-graphify palette action', () => {
  it('is always advertised in the system group', () => {
    const actions = getAvailableActions(createInitialExplorerState(), []);
    const entry = actions.find((action) => action.id === 'import-graphify');
    expect(entry).toBeDefined();
    expect(entry?.group).toBe('system');
    expect(entry?.label).toBe('Import Graphify graph.json…');
  });
});
