import { describe, expect, it, vi } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createAppearanceReducers } from '../../src/renderer/graph/appearance-reducers';
import { createGraph } from '../../src/renderer/graph/create-graph';
import {
  drawViewportSafeNodeLabel,
  placeGraphLabel,
  selectGraphLabelIds,
} from '../../src/renderer/graph/label-policy';

describe('graph label viewport policy', () => {
  it('places a long right-edge label to the left without crossing the viewport padding', () => {
    const placement = placeGraphLabel({
      x: 292,
      y: 80,
      nodeSize: 8,
      labelWidth: 104,
      labelHeight: 12,
    }, { width: 320, height: 180 }, 8);

    expect(placement.side).toBe('left');
    expect(placement.x).toBeGreaterThanOrEqual(8);
    expect(placement.x + placement.width).toBeLessThanOrEqual(312);
  });

  it('draws a Chronicle-style right-edge label at the viewport-safe placement', () => {
    const fillText = vi.fn();
    const context = {
      canvas: { clientWidth: 320, clientHeight: 180, width: 320, height: 180 },
      measureText: vi.fn(() => ({ width: 104 })),
      save: vi.fn(),
      restore: vi.fn(),
      fillText,
      font: '',
      fillStyle: '',
      textBaseline: 'alphabetic' as CanvasTextBaseline,
    } as unknown as CanvasRenderingContext2D;

    drawViewportSafeNodeLabel(
      context,
      { x: 292, y: 80, size: 8, label: 'signal-platform' },
      {
        labelSize: 12,
        labelFont: 'Inter',
        labelWeight: 'normal',
        labelColor: { color: '#eef1f5' },
      } as Parameters<typeof drawViewportSafeNodeLabel>[2],
    );

    expect(fillText).toHaveBeenCalledOnce();
    expect(fillText.mock.calls[0]?.[1]).toBeLessThan(180);
  });

  it('keeps selected then ordered important labels and rejects lower-priority collisions', () => {
    const selected = { id: 'selected', x: 90, y: 60, nodeSize: 8, labelWidth: 70, labelHeight: 12, priority: 0 };
    const repository = { id: 'repository', x: 92, y: 61, nodeSize: 8, labelWidth: 80, labelHeight: 12, priority: 10 };
    const owner = { id: 'owner', x: 92, y: 61, nodeSize: 8, labelWidth: 45, labelHeight: 12, priority: 100 };
    const independent = { id: 'independent', x: 220, y: 120, nodeSize: 8, labelWidth: 60, labelHeight: 12, priority: 200 };

    const labels = selectGraphLabelIds(
      [owner, independent, repository, selected],
      { width: 320, height: 180 },
      { edgePadding: 8, collisionPadding: 3, maximumLabels: 3 },
    );

    expect([...labels]).toEqual(['selected', 'independent']);
  });

  it('does not place a non-selected label through a neighboring node', () => {
    const labels = selectGraphLabelIds(
      [
        { id: 'owner', x: 90, y: 60, nodeSize: 10, labelWidth: 54, labelHeight: 12, priority: 100 },
        { id: 'repository', x: 230, y: 120, nodeSize: 8, labelWidth: 60, labelHeight: 12, priority: 200 },
      ],
      { width: 320, height: 180 },
      {
        edgePadding: 8,
        collisionPadding: 3,
        maximumLabels: 3,
        nodeObstacles: [
          { id: 'owner', x: 90, y: 60, radius: 10 },
          { id: 'domain', x: 122, y: 60, radius: 14 },
          { id: 'repository', x: 230, y: 120, radius: 8 },
        ],
      },
    );

    expect([...labels]).toEqual(['repository']);
  });

  it('uses a deterministic viewport budget after priority ordering', () => {
    const candidates = Array.from({ length: 8 }, (_, index) => ({
      id: `label-${index}`,
      x: 20 + index * 34,
      y: 50,
      nodeSize: 4,
      labelWidth: 20,
      labelHeight: 12,
      priority: index,
    }));

    const first = selectGraphLabelIds(
      [...candidates].reverse(),
      { width: 400, height: 180 },
      { edgePadding: 4, collisionPadding: 0, maximumLabels: 3 },
    );
    const second = selectGraphLabelIds(
      candidates,
      { width: 400, height: 180 },
      { edgePadding: 4, collisionPadding: 0, maximumLabels: 3 },
    );

    expect([...first]).toEqual(['label-0', 'label-1', 'label-2']);
    expect([...second]).toEqual([...first]);
  });

  it('removes labels rejected by the screen policy while retaining node hit targets', () => {
    const graph = createGraph(baseline as SnapshotV2);
    const ownerId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'owner')!;
    const domainId = graph.nodes().find((id) => graph.getNodeAttribute(id, 'type') === 'domain')!;
    const reducers = createAppearanceReducers(
      graph,
      new Set(graph.nodes()),
      {},
      undefined,
      new Set([ownerId]),
    );

    const owner = reducers.nodeReducer(ownerId, graph.getNodeAttributes(ownerId));
    const domain = reducers.nodeReducer(domainId, graph.getNodeAttributes(domainId));

    expect(owner.label).toBe(graph.getNodeAttribute(ownerId, 'label'));
    expect(domain.label).toBeNull();
    expect(domain.hidden).toBe(false);
  });
});
