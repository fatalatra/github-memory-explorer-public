import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { createAppearanceReducers, createOrbitHitModel } from '../../src/renderer/graph/appearance-reducers';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { createOrbitCameraPublisher } from '../../src/renderer/modes/GalaxyView';
import { materializeOrbit, type OrbitRenderSet } from '../../src/renderer/modes/orbit-materialization';
import type { SemanticTier } from '../../src/renderer/graph/semantic-lod';
import type { SnapshotV2 } from '../../src/shared/contracts';

const snapshot = baseline as SnapshotV2;

describe('Orbit Sigma hit model', () => {
  it('visible planets use one radius for drawing and picking', () => {
    const graph = createGraph(snapshot);
    const renderSet = materializeOrbit(snapshot, createInitialExplorerState(), 'structural');
    const model = createOrbitHitModel(graph, renderSet);
    const reducers = createAppearanceReducers(
      graph,
      model.renderableNodeIds,
      {},
      renderSet.labelIds,
      undefined,
      model.renderableEdgeIds,
    );

    expect([...model.renderableNodeIds].sort()).toEqual([...renderSet.nodeIds].sort());
    expect([...model.renderableEdgeIds].sort()).toEqual([...renderSet.edgeIds].sort());
    expect(model.drawableRadiusById).toEqual(model.pickRadiusById);
    for (const nodeId of model.renderableNodeIds) {
      const appearance = reducers.nodeReducer(nodeId, graph.getNodeAttributes(nodeId));
      expect(appearance.size).toBe(model.drawableRadiusById[nodeId]);
    }
  });

  it('rejects an Orbit edge whose endpoint is not in the render set', () => {
    const graph = createGraph(snapshot);
    const [edgeId] = graph.edges();
    const [source] = graph.extremities(edgeId!);
    const incompleteRenderSet = {
      nodeIds: Object.freeze([source]),
      edgeIds: Object.freeze([edgeId!]),
    } as Pick<OrbitRenderSet, 'nodeIds' | 'edgeIds'>;

    expect(() => createOrbitHitModel(graph, incompleteRenderSet))
      .toThrow(/Orbit edge .* connects a node outside the render set/u);
  });

  it('camera motion does not publish React state absent a tier change', () => {
    const semanticTierRef: { current: SemanticTier } = { current: 'structural' };
    const semanticPublishes = vi.fn();
    const localZoomPublishes = vi.fn();
    const scheduled: FrameRequestCallback[] = [];
    const publisher = createOrbitCameraPublisher(
      semanticTierRef,
      semanticPublishes,
      localZoomPublishes,
      (callback) => {
        scheduled.push(callback);
        return scheduled.length;
      },
    );

    publisher.offer({ x: 0, y: 0, scale: 1 / 0.92 });
    scheduled.shift()!(16);
    publisher.offer({ x: 0, y: 0, scale: 1 / 0.91 });
    scheduled.shift()!(32);

    expect(semanticPublishes).not.toHaveBeenCalled();
    expect(localZoomPublishes.mock.calls[0]?.[0]).toBeCloseTo(0.92);
    expect(localZoomPublishes.mock.calls[1]?.[0]).toBeCloseTo(0.91);
  });
});
