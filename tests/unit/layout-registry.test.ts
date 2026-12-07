import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { LayoutRegistry } from '../../src/renderer/graph/layout-registry';
import { SigmaGraphView } from '../../src/renderer/graph/sigma-graph-view';

const snapshot = baseline as SnapshotV2;

describe('LayoutRegistry binding contract', () => {
  it('copies and freezes every finite named coordinate without filter recomputation', () => {
    const source = structuredClone(snapshot.layouts);
    const registry = new LayoutRegistry(source);
    const repositoryId = snapshot.entities.find((entity) => entity.type === 'repository')!.id;
    const before = registry.get('galaxy', repositoryId);
    const map = registry.getLayout('galaxy');

    source.galaxy[repositoryId].x += 1000;
    registry.setVisible(new Set([repositoryId]));

    expect(registry.get('galaxy', repositoryId)).toEqual(before);
    expect(registry.getLayout('galaxy')).toBe(map);
    expect(Object.isFrozen(map)).toBe(true);
    for (const name of registry.names) {
      expect(Object.keys(registry.getLayout(name))).toHaveLength(79);
      expect(Object.values(registry.getLayout(name)).every((point) => (
        Object.isFrozen(point) && Number.isFinite(point.x) && Number.isFinite(point.y)
      ))).toBe(true);
    }
  });

  it('rejects incomplete and non-finite maps', () => {
    const incomplete = structuredClone(snapshot.layouts);
    delete incomplete.blueprint[snapshot.entities[0].id];
    expect(() => new LayoutRegistry(incomplete)).toThrow(/exactly the same entity ids/u);

    const nonFinite = structuredClone(snapshot.layouts);
    nonFinite.chronicle[snapshot.entities[0].id].x = Number.NaN;
    expect(() => new LayoutRegistry(nonFinite)).toThrow(/finite point/u);
  });

  it('rejects layout-only IDs when paired with the graph', () => {
    const extraId = 'file:00000000000000000000';
    const extra = structuredClone(snapshot.layouts);
    for (const name of ['galaxy', 'blueprint', 'chronicle'] as const) {
      extra[name][extraId] = { x: 0, y: 0 };
    }
    const graph = createGraph(snapshot);
    const registry = new LayoutRegistry(extra);

    expect(() => registry.assertExactEntityIds(graph.nodes())).toThrow(/exactly match graph entity ids/u);
    expect(() => new SigmaGraphView(graph, registry)).toThrow(/exactly match graph entity ids/u);
  });
});
