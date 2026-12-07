import { describe, expect, it } from 'vitest';

import { getAvailableActions } from '../../src/renderer/app/actions';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { formatGraphifyFileChangedStatus } from '../../src/renderer/app/graphify-import-status';

describe('formatGraphifyFileChangedStatus', () => {
  it('asks the user to re-import when the watched graph file changes', () => {
    expect(formatGraphifyFileChangedStatus({ path: 'C:\\graphs\\graph.json', mtimeMs: 1720000000000 }))
      .toBe('Graphify file changed on disk — re-import?');
  });
});

describe('reimport-graphify palette action', () => {
  it('is hidden while no graphify import path is known', () => {
    const actions = getAvailableActions(createInitialExplorerState(), []);
    expect(actions.find((action) => action.id === 'reimport-graphify')).toBeUndefined();
  });

  it('is offered in the system group once an import path is known', () => {
    const actions = getAvailableActions(createInitialExplorerState(), [], {
      graphifyReimportPath: 'C:\\graphs\\graph.json',
    });
    const entry = actions.find((action) => action.id === 'reimport-graphify');
    expect(entry).toBeDefined();
    expect(entry?.group).toBe('system');
    expect(entry?.label).toBe('Re-import Graphify graph');
  });
});
