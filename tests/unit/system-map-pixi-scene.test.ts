import { describe, expect, it } from 'vitest';
import {
  createSystemMapScene,
  type SystemMapSceneProjection,
} from '../../src/renderer/modes/system-map-pixi-scene';
import type { SystemMapLayout } from '../../src/renderer/modes/system-map-layout';

const layout = {
  nodeById: {
    core: { id: 'core', kind: 'core', x: 500, y: 330, width: 260, height: 170 },
    ai: { id: 'ai', kind: 'sector', x: 190, y: 155, width: 230, height: 92 },
    trading: { id: 'trading', kind: 'sector', x: 180, y: 330, width: 230, height: 92 },
    ghost: { id: 'ghost', kind: 'sector', x: 810, y: 155, width: 230, height: 92 },
    products: { id: 'products', kind: 'sector', x: 810, y: 505, width: 230, height: 92 },
    unsorted: { id: 'unsorted', kind: 'sector', x: 190, y: 505, width: 230, height: 92 },
    repository: { id: 'repository', kind: 'repository', x: 72, y: 330, width: 230, height: 112 },
  },
  sectors: [],
  bounds: { x: -100, y: -100, width: 1200, height: 860 },
  fitBounds: { x: 0, y: 0, width: 1000, height: 660 },
} as unknown as SystemMapLayout;

const overviewProjection: SystemMapSceneProjection = {
  tier: 'overview',
  nodeIds: ['core', 'ai', 'trading', 'ghost', 'products', 'unsorted'],
  edgeIds: ['bus:ai', 'bus:trading', 'bus:ghost', 'bus:products', 'bus:unsorted'],
  labelIds: ['core', 'ai', 'trading', 'ghost', 'products', 'unsorted'],
};

describe('System Map Pixi scene', () => {
  it('overview materializes only core, domains, and structural cables', () => {
    const scene = createSystemMapScene(overviewProjection, layout);

    expect(scene.displayedNodeIds).toHaveLength(6);
    expect(scene.displayedEdgeIds).toHaveLength(5);
    expect(scene.displayedEdgeIds.length).toBeLessThanOrEqual(96);
  });

  it('spatial hits equal exactly the displayed IDs', () => {
    const projection: SystemMapSceneProjection = {
      ...overviewProjection,
      tier: 'focus',
      nodeIds: [...overviewProjection.nodeIds, 'repository'],
      labelIds: ['core', 'repository'],
    };
    const scene = createSystemMapScene(projection, layout);

    expect([...scene.hitIndex.ids()].sort()).toEqual([...scene.displayedNodeIds].sort());
    expect(scene.hitIndex.hit(72, 330)?.id).toBe('repository');
  });

  it('drops IDs which are not present in the current geometry', () => {
    const scene = createSystemMapScene({ ...overviewProjection, nodeIds: [...overviewProjection.nodeIds, 'stale'] }, layout);
    expect(scene.displayedNodeIds).not.toContain('stale');
    expect([...scene.hitIndex.ids()]).not.toContain('stale');
  });
});
