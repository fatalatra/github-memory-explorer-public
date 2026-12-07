import { describe, expect, test } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { validateSnapshotV2 } from '../../src/shared/schema';
import { createScaleSnapshot } from '../fixtures/scale-snapshot';

const source = baseline as SnapshotV2;

describe('scale snapshot fixture', () => {
  test.each([5_070, 20_000, 50_000])('creates a valid skewed %i-entity fixture', (target) => {
    const snapshot = createScaleSnapshot(source, target);

    expect(snapshot.entities).toHaveLength(target);
    expect(snapshot.entities.filter((entity) => entity.type === 'owner')).toHaveLength(1);
    expect(new Set(snapshot.entities.map((entity) => entity.id)).size).toBe(target);
    expect(snapshot.entities.filter((entity) => entity.type === 'file').length).toBeGreaterThan(target * 0.5);
    const entityIds = new Set(snapshot.entities.map((entity) => entity.id));
    expect(snapshot.relationships.every((relationship) => (
      entityIds.has(relationship.source) && entityIds.has(relationship.target)
    ))).toBe(true);
    expect(validateSnapshotV2(snapshot)).toBe(snapshot);
  });

  test('rejects a target smaller than the baseline', () => {
    expect(() => createScaleSnapshot(source, source.entities.length - 1))
      .toThrow('targetEntityCount must be an integer at least as large as baseline');
  });
});
