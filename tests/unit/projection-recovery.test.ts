import { describe, expect, it } from 'vitest';

import {
  resolveProjectionRecovery,
  retainProjectionAfterFailure,
} from '../../src/renderer/graph/projection-recovery';

describe('projection recovery', () => {
  it('keeps the last valid projection after a worker error', () => {
    const previousProjection = Object.freeze({ revision: 7, nodes: ['repository:signal-platform'] });

    const recovery = retainProjectionAfterFailure(
      previousProjection,
      new Error('layout worker stopped'),
    );

    expect(recovery.projection).toBe(previousProjection);
    expect(recovery.state).toMatchObject({
      kind: 'recoverable-error',
      actions: ['retry'],
    });
  });

  it('keeps a valid projection mounted while background refresh is running', () => {
    const previousProjection = Object.freeze({ revision: 7 });

    const state = resolveProjectionRecovery(previousProjection, ['repository:signal-platform'], {
      refreshing: true,
    });

    expect(state).toMatchObject({ kind: 'refreshing', actions: [] });
  });

  it('empty input exposes Reset and Refresh instead of a blank interactive canvas', () => {
    const state = resolveProjectionRecovery(undefined, []);

    expect(state).toEqual({
      kind: 'empty',
      message: 'No valid map is available yet.',
      actions: ['reset', 'refresh'],
    });
  });
});
