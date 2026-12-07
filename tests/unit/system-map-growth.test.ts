import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { computeSystemMapLayout } from '../../src/renderer/modes/system-map-layout';
import { createSystemMapModel } from '../../src/renderer/modes/system-map-model';
import { createSystemMapGrowthSnapshot } from '../fixtures/system-map-growth';

const snapshot = baseline as SnapshotV2;

describe('System Map growth fixture', () => {
  it('creates five times the real topology with finite layout bounds', () => {
    const grown = createSystemMapGrowthSnapshot(snapshot, 5);
    const model = createSystemMapModel(grown, createInitialExplorerState({ mode: 'blueprint' }));
    const layout = computeSystemMapLayout(model);

    expect(grown.entities.length).toBeGreaterThan(snapshot.entities.length * 4);
    expect(grown.relationships.length).toBeGreaterThan(snapshot.relationships.length * 4);
    expect(model.nodes.length).toBe(grown.entities.length);
    expect(model.sectors.length).toBe(20);
    expect(layout.bounds.width).toBeGreaterThan(0);
    expect(layout.bounds.height).toBeGreaterThan(0);
  });
});
