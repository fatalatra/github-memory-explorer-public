import { describe, expect, it } from 'vitest';

import { getAvailableActions } from '../../src/renderer/app/actions';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import {
  formatGraphExportStats,
  graphExportErrorMessage,
} from '../../src/renderer/app/graph-export-status';

describe('formatGraphExportStats', () => {
  it('summarizes a successful export with target path and byte count', () => {
    expect(formatGraphExportStats({
      written: ['C:\\repo\\.graphify\\graph.json', 'C:\\repo\\.gitattributes'],
      bytes: 4321,
    })).toBe('Exported graph to C:\\repo\\.graphify\\graph.json (4321 bytes)');
  });

  it('falls back to the canonical relative target when nothing was written', () => {
    expect(formatGraphExportStats({ written: [], bytes: 2 }))
      .toBe('Exported graph to .graphify/graph.json (2 bytes)');
  });
});

describe('graphExportErrorMessage', () => {
  it('surfaces the service rejection detail', () => {
    expect(graphExportErrorMessage(new Error('repoPath is not a git repository (missing .git): C:\\repo')))
      .toBe('Graph export failed: repoPath is not a git repository (missing .git): C:\\repo');
  });

  it('degrades to a generic detail for non-Error rejections', () => {
    expect(graphExportErrorMessage('boom')).toBe('Graph export failed: unknown error');
    expect(graphExportErrorMessage(new Error('   '))).toBe('Graph export failed: unknown error');
  });
});

describe('export-graph-repo palette action', () => {
  it('is always offered in the system group', () => {
    const actions = getAvailableActions(createInitialExplorerState(), []);
    const entry = actions.find((action) => action.id === 'export-graph-repo');
    expect(entry).toBeDefined();
    expect(entry?.group).toBe('system');
    expect(entry?.label).toBe('Export graph to repo (.graphify)');
  });
});
