import { describe, expect, it } from 'vitest';
import {
  createAppearanceReducers,
  createOrbitHitModel,
  godNodeSize,
  orbitNodeScreenCap,
} from '../../src/renderer/graph/appearance-reducers';
import { createGraph } from '../../src/renderer/graph/create-graph';
import {
  GOD_NODE_MIN_DEGREE,
  isGodNode,
  materializeTier,
} from '../../src/renderer/graph/semantic-lod';
import type { Entity, EntityType, Relationship, SnapshotV2 } from '../../src/shared/contracts';

describe('god node eligibility (noise filter, Graphify analyze.py style)', () => {
  it('marks high-degree structural nodes as god nodes at the degree floor', () => {
    expect(isGodNode('repository', GOD_NODE_MIN_DEGREE)).toBe(true);
    expect(isGodNode('repository', GOD_NODE_MIN_DEGREE - 1)).toBe(false);
    expect(isGodNode('owner', GOD_NODE_MIN_DEGREE + 100)).toBe(true);
    expect(isGodNode('domain', GOD_NODE_MIN_DEGREE)).toBe(true);
  });

  // Contract update (Wave-1 hardening): previously `undefined` was treated as
  // god-eligible; a node without a type is now conservatively treated as noise
  // so future SemanticNode producers that omit `type` cannot bypass the
  // mechanical-hub filter.
  it('never promotes nodes with a missing or unknown type, regardless of degree', () => {
    expect(isGodNode(undefined, GOD_NODE_MIN_DEGREE)).toBe(false);
    expect(isGodNode(undefined, 10_000)).toBe(false);
    expect(isGodNode('futureUnrecognizedType' as EntityType, 10_000)).toBe(false);
  });

  it('never promotes mechanical hubs (file/artifact/activityBucket) regardless of degree', () => {
    expect(isGodNode('file', 10_000)).toBe(false);
    expect(isGodNode('artifact', 10_000)).toBe(false);
    expect(isGodNode('activityBucket', 10_000)).toBe(false);
  });
});

describe('god node ranking (semantic-lod rankNodes)', () => {
  it('ranks a god node above a fresher ordinary node when nothing is forced', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'fresh', type: 'repository', degree: 4, timestamp: '2026-02-01' },
        { id: 'god', type: 'repository', degree: GOD_NODE_MIN_DEGREE + 14, timestamp: '2024-01-01' },
      ],
      edges: [],
    });

    expect([...result.nodeIds]).toEqual(['god', 'fresh']);
  });

  it('keeps recency ahead of a high-degree node below the god floor', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'fresh', type: 'repository', degree: 4, timestamp: '2026-02-01' },
        { id: 'veteran', type: 'repository', degree: GOD_NODE_MIN_DEGREE - 1, timestamp: '2024-01-01' },
      ],
      edges: [],
    });

    expect([...result.nodeIds]).toEqual(['fresh', 'veteran']);
  });

  it('denies god priority to a mechanical file hub even with extreme degree', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'file-hub', type: 'file', degree: 400, timestamp: '2025-06-01' },
        { id: 'repo-god', type: 'repository', degree: GOD_NODE_MIN_DEGREE + 10, timestamp: '2025-06-01' },
        { id: 'fresh', type: 'commit', degree: 1, timestamp: '2026-02-01' },
      ],
      edges: [],
    });

    expect([...result.nodeIds]).toEqual(['repo-god', 'fresh', 'file-hub']);
  });

  it('gives no god priority to a high-degree node whose type is missing', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'fresh', type: 'repository', degree: 4, timestamp: '2026-02-01' },
        { id: 'typeless', degree: GOD_NODE_MIN_DEGREE + 100, timestamp: '2024-01-01' },
      ],
      edges: [],
    });

    expect([...result.nodeIds]).toEqual(['fresh', 'typeless']);
  });

  it('still breaks god-vs-god ties by degree', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'god-small', type: 'repository', degree: GOD_NODE_MIN_DEGREE + 1, timestamp: '2025-06-01' },
        { id: 'god-large', type: 'repository', degree: GOD_NODE_MIN_DEGREE + 90, timestamp: '2025-06-01' },
      ],
      edges: [],
    });

    expect([...result.nodeIds]).toEqual(['god-large', 'god-small']);
  });
});

describe('god node sizing (Dense Instrument screen caps)', () => {
  it('exposes the same screen-space caps as the Sigma view', () => {
    expect(orbitNodeScreenCap('owner')).toBe(11);
    expect(orbitNodeScreenCap('domain')).toBe(9);
    expect(orbitNodeScreenCap('repository')).toBe(5.5);
    expect(orbitNodeScreenCap('file')).toBe(3.2);
  });

  it('grows god node size proportionally to the square root of degree', () => {
    const base = 2;
    const atFloor = godNodeSize(base, 'owner', GOD_NODE_MIN_DEGREE);
    const atQuad = godNodeSize(base, 'owner', GOD_NODE_MIN_DEGREE * 4);

    expect(atFloor).toBeGreaterThan(base);
    expect((atQuad - base) / (atFloor - base)).toBeCloseTo(2, 8);
  });

  it('clamps boosted sizes into the per-type screen caps', () => {
    expect(godNodeSize(5.5, 'owner', 1_000_000)).toBe(11);
    expect(godNodeSize(2.8, 'repository', 1_000_000)).toBe(5.5);
    expect(godNodeSize(4.4, 'domain', 1_000_000)).toBe(9);
  });

  it('leaves ordinary and mechanical-hub nodes at their base size', () => {
    expect(godNodeSize(2.8, 'repository', GOD_NODE_MIN_DEGREE - 1)).toBe(2.8);
    expect(godNodeSize(1.6, 'file', 1_000_000)).toBe(1.6);
    expect(godNodeSize(1.6, 'artifact', 1_000_000)).toBe(1.6);
  });
});

describe('god node rendering keeps hit-set identical to render-set', () => {
  const buildSnapshot = (): SnapshotV2 => {
    const owner: Entity = {
      id: 'owner:o', type: 'owner', label: 'Owner', confidence: 'confirmed', sourceRef: 'test://owner',
    };
    const repoGod: Entity = {
      id: 'repository:god', type: 'repository', label: 'God repo', confidence: 'confirmed', sourceRef: 'test://god',
    };
    const repoPlain: Entity = {
      id: 'repository:plain', type: 'repository', label: 'Plain repo', confidence: 'confirmed', sourceRef: 'test://plain',
    };
    const files: Entity[] = Array.from({ length: 70 }, (_, index) => ({
      id: `file:f-${index}`,
      type: 'file' as const,
      label: `f-${index}.ts`,
      confidence: 'confirmed' as const,
      sourceRef: 'test://file',
      repositoryId: repoGod.id,
    }));
    const entities = [owner, repoGod, repoPlain, ...files];
    const relationships: Relationship[] = [
      { id: 'contains:owner-god', source: owner.id, target: repoGod.id, type: 'contains', confidence: 'confirmed', sourceRef: 'test://r' },
      { id: 'contains:owner-plain', source: owner.id, target: repoPlain.id, type: 'contains', confidence: 'confirmed', sourceRef: 'test://r' },
      ...files.map((file, index): Relationship => ({
        id: `contains:god-${index}`, source: repoGod.id, target: file.id, type: 'contains', confidence: 'confirmed', sourceRef: 'test://r',
      })),
      // Mechanical hub: file:f-0 collects 60 inbound reference edges (degree 61 >= floor).
      ...files.slice(1, 61).map((file, index): Relationship => ({
        id: `references:hub-${index}`, source: file.id, target: 'file:f-0', type: 'references', confidence: 'confirmed', sourceRef: 'test://r',
      })),
    ];
    const point = (id: string) => ({ x: id.length, y: id.length / 2 });
    const layout = Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)]));
    return {
      schemaVersion: 2,
      refreshScopeVersion: 1,
      owner: 'fatalatra',
      generatedAt: '2026-01-01T00:00:00.000Z',
      sanitizerVersion: 'test',
      entities,
      relationships,
      layouts: { galaxy: layout, blueprint: layout, chronicle: layout },
      coverage: {},
    };
  };

  it('draws and picks god nodes with one boosted, capped radius — no custom pick geometry', () => {
    const graph = createGraph(buildSnapshot());
    const renderSet = {
      nodeIds: Object.freeze(graph.nodes()),
      edgeIds: Object.freeze(graph.edges()),
    };
    const model = createOrbitHitModel(graph, renderSet);
    const reducers = createAppearanceReducers(graph, model.renderableNodeIds, {});

    const godAttributes = graph.getNodeAttributes('repository:god');
    expect(graph.degree('repository:god')).toBeGreaterThanOrEqual(GOD_NODE_MIN_DEGREE);
    const godAppearance = reducers.nodeReducer('repository:god', godAttributes);
    expect(godAppearance.size).toBeGreaterThan(godAttributes.size);
    expect(godAppearance.size).toBeLessThanOrEqual(orbitNodeScreenCap('repository'));
    expect(godAppearance.size).toBe(model.drawableRadiusById['repository:god']);
    expect(model.pickRadiusById).toEqual(model.drawableRadiusById);
  });

  it('gives the mechanical file hub neither a size boost nor god radius', () => {
    const graph = createGraph(buildSnapshot());
    const renderSet = {
      nodeIds: Object.freeze(graph.nodes()),
      edgeIds: Object.freeze(graph.edges()),
    };
    const model = createOrbitHitModel(graph, renderSet);
    const reducers = createAppearanceReducers(graph, model.renderableNodeIds, {});

    expect(graph.degree('file:f-0')).toBeGreaterThanOrEqual(GOD_NODE_MIN_DEGREE);
    const hubAttributes = graph.getNodeAttributes('file:f-0');
    const hubAppearance = reducers.nodeReducer('file:f-0', hubAttributes);
    expect(hubAppearance.size).toBe(hubAttributes.size);
    expect(model.drawableRadiusById['file:f-0']).toBe(hubAttributes.size);
  });

  it('leaves sub-floor nodes untouched in reducer and hit model', () => {
    const graph = createGraph(buildSnapshot());
    const renderSet = {
      nodeIds: Object.freeze(graph.nodes()),
      edgeIds: Object.freeze(graph.edges()),
    };
    const model = createOrbitHitModel(graph, renderSet);
    const reducers = createAppearanceReducers(graph, model.renderableNodeIds, {});

    const plainAttributes = graph.getNodeAttributes('repository:plain');
    const plainAppearance = reducers.nodeReducer('repository:plain', plainAttributes);
    expect(plainAppearance.size).toBe(plainAttributes.size);
    expect(model.drawableRadiusById['repository:plain']).toBe(plainAttributes.size);
  });
});
