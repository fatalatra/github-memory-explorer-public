import { describe, expect, it } from 'vitest';
import type { Entity, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { createGraph, type MemoryGraph } from '../../src/renderer/graph/create-graph';
import {
  DEFAULT_COHESION_THRESHOLD,
  DEFAULT_COMMUNITY_MIN_SIZE,
  detectCommunities,
  type CommunityDetection,
} from '../../src/renderer/graph/communities';

function makeEntity(id: string, label?: string): Entity {
  return {
    id,
    type: 'module',
    label: label ?? id,
    confidence: 'confirmed',
    sourceRef: `src:${id}`,
  };
}

function makeRelationship(id: string, source: string, target: string): Relationship {
  return { id, source, target, type: 'related', confidence: 'confirmed', sourceRef: `src:${id}` };
}

function makeGraph(entities: Entity[], relationships: Relationship[]): MemoryGraph {
  const layouts = { galaxy: {}, blueprint: {}, chronicle: {} } as SnapshotV2['layouts'];
  entities.forEach((entity, index) => {
    for (const name of ['galaxy', 'blueprint', 'chronicle'] as const) {
      layouts[name][entity.id] = { x: index, y: index };
    }
  });
  const snapshot: SnapshotV2 = {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt: '2026-01-01T00:00:00.000Z',
    sanitizerVersion: '1',
    entities,
    relationships,
    layouts,
    coverage: {},
  };
  return createGraph(snapshot);
}

function cliqueIds(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
}

function cliqueRelationships(ids: readonly string[], keyPrefix: string): Relationship[] {
  const out: Relationship[] = [];
  let counter = 0;
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      out.push(makeRelationship(`${keyPrefix}${counter++}`, ids[i]!, ids[j]!));
    }
  }
  return out;
}

function groupsOf(detection: CommunityDetection): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const [nodeId, cid] of detection.nodeCommunity) {
    const members = groups.get(cid) ?? [];
    members.push(nodeId);
    groups.set(cid, members);
  }
  return groups;
}

function twoClusterGraph(): { graph: MemoryGraph; a: string[]; b: string[] } {
  const a = cliqueIds('a', 8);
  const b = cliqueIds('b', 8);
  const relationships = [
    ...cliqueRelationships(a, 'ra'),
    ...cliqueRelationships(b, 'rb'),
    makeRelationship('rx', 'a0', 'b0'),
  ];
  const entities = [...a, ...b].map((id) => makeEntity(id, `Label ${id}`));
  return { graph: makeGraph(entities, relationships), a, b };
}

describe('detectCommunities', () => {
  it('finds two obvious clusters as two communities', () => {
    const { graph, a, b } = twoClusterGraph();
    const detection = detectCommunities(graph);

    expect(detection.communities.size).toBe(2);
    const groups = groupsOf(detection);
    const membership = [...groups.values()].map((members) => [...members].sort());
    expect(membership).toContainEqual(a);
    expect(membership).toContainEqual(b);
    for (const info of detection.communities.values()) {
      expect(info.size).toBe(8);
      // 28 internal edges, 1 external bridge.
      expect(info.cohesion).toBeCloseTo(28 / 29, 5);
    }
  });

  it('is deterministic across runs and across shuffled ingest order', () => {
    const { graph, a, b } = twoClusterGraph();
    const first = detectCommunities(graph);
    const second = detectCommunities(graph);
    expect([...second.nodeCommunity]).toEqual([...first.nodeCommunity]);
    expect([...second.communities]).toEqual([...first.communities]);

    const shuffledEntities = [...b, ...a].map((id) => makeEntity(id, `Label ${id}`));
    const shuffledRelationships = [
      makeRelationship('rx', 'a0', 'b0'),
      ...cliqueRelationships(b, 'rb'),
      ...cliqueRelationships(a, 'ra'),
    ];
    const shuffled = detectCommunities(makeGraph(shuffledEntities, shuffledRelationships));
    expect([...shuffled.nodeCommunity]).toEqual([...first.nodeCommunity]);
    expect([...shuffled.communities]).toEqual([...first.communities]);
  });

  it('splits an oversized community back into its natural clusters', () => {
    const a = cliqueIds('a', 8);
    const b = cliqueIds('b', 8);
    const c = cliqueIds('c', 8);
    const d = cliqueIds('d', 8);
    const relationships = [
      ...cliqueRelationships(a, 'ra'),
      ...cliqueRelationships(b, 'rb'),
      ...cliqueRelationships(c, 'rc'),
      ...cliqueRelationships(d, 'rd'),
    ];
    // Five parallel bridges between a-b and b-c: at resolution 0.1 Louvain
    // merges a+b+c into one 24-node community (> 25% of 32 nodes), which the
    // oversized-split pass must divide again.
    for (let i = 0; i < 5; i += 1) {
      relationships.push(makeRelationship(`xab${i}`, a[i]!, b[i]!));
      relationships.push(makeRelationship(`xbc${i}`, b[i]!, c[i]!));
    }
    const graph = makeGraph([...a, ...b, ...c, ...d].map((id) => makeEntity(id)), relationships);

    const detection = detectCommunities(graph, { resolution: 0.1 });
    expect(detection.communities.size).toBe(4);
    const membership = [...groupsOf(detection).values()].map((members) => [...members].sort());
    for (const clique of [a, b, c, d]) expect(membership).toContainEqual(clique);
  });

  it('re-splits a low-cohesion community only when it crosses the tuned threshold', () => {
    const path = cliqueIds('p', 12);
    const clique = cliqueIds('k', 8);
    const relationships = path.slice(1).map((id, index) => makeRelationship(`rp${index}`, path[index]!, id));
    relationships.push(...cliqueRelationships(clique, 'rk'));
    const build = () => makeGraph([...path, ...clique].map((id) => makeEntity(id)), relationships);

    const baseline = detectCommunities(build());
    expect(baseline.communities.size).toBe(3); // k-clique + two path segments
    // Defaults (minSize 50, threshold 0.05) never touch these small cohesive groups.
    const defaults = detectCommunities(build(), {
      minSize: DEFAULT_COMMUNITY_MIN_SIZE,
      cohesionThreshold: DEFAULT_COHESION_THRESHOLD,
    });
    expect([...defaults.nodeCommunity]).toEqual([...baseline.nodeCommunity]);

    // The 4-node path segment has cohesion 0.75 < 0.8 and size >= 4: re-split.
    const tuned = detectCommunities(build(), { minSize: 4, cohesionThreshold: 0.8 });
    expect(tuned.communities.size).toBe(4);
    for (const info of tuned.communities.values()) expect(info.size).toBeLessThanOrEqual(8);
  });

  it('keeps community IDs stable across a small perturbation when previous is given', () => {
    const { graph, a } = twoClusterGraph();
    const base = detectCommunities(graph);

    const perturbed = twoClusterGraph();
    const entities = [...perturbed.a, ...perturbed.b, 'a-new'].map((id) => makeEntity(id, `Label ${id}`));
    const relationships = [
      ...cliqueRelationships(perturbed.a, 'ra'),
      ...cliqueRelationships(perturbed.b, 'rb'),
      makeRelationship('rx', 'a0', 'b0'),
      makeRelationship('rn', 'a-new', 'a0'),
    ];
    const next = detectCommunities(makeGraph(entities, relationships), { previous: base.nodeCommunity });

    expect(next.nodeCommunity.get('a1')).toBe(base.nodeCommunity.get('a1'));
    expect(next.nodeCommunity.get('b1')).toBe(base.nodeCommunity.get('b1'));
    // The new leaf joins the a-cluster and therefore inherits its stable ID.
    expect(next.nodeCommunity.get('a-new')).toBe(base.nodeCommunity.get(a[1]!));
  });

  it('names each community after its highest-degree member label', () => {
    const { graph } = twoClusterGraph();
    const detection = detectCommunities(graph);
    const names = [...detection.communities.values()].map((info) => info.name).sort();
    // a0 / b0 hold the bridge edge and out-degree their clique mates.
    expect(names).toEqual(['Label a0', 'Label b0']);
  });

  it('breaks naming ties by ascending node id', () => {
    const graph = makeGraph(
      [makeEntity('ta', 'Zeta'), makeEntity('tb', 'Alpha'), makeEntity('tc', 'Beta')],
      [
        makeRelationship('t1', 'ta', 'tb'),
        makeRelationship('t2', 'tb', 'tc'),
        makeRelationship('t3', 'ta', 'tc'),
      ],
    );
    const detection = detectCommunities(graph);
    expect(detection.communities.size).toBe(1);
    expect([...detection.communities.values()][0]!.name).toBe('Zeta');
  });

  it('assigns every node a singleton community when the graph has no edges', () => {
    const graph = makeGraph([makeEntity('n1', 'One'), makeEntity('n2', 'Two')], []);
    const detection = detectCommunities(graph);
    expect(detection.communities.size).toBe(2);
    for (const [cid, info] of detection.communities) {
      expect(info.size).toBe(1);
      expect(info.cohesion).toBe(1);
      expect(['One', 'Two']).toContain(info.name);
      expect(detection.nodeCommunity.get(info.name === 'One' ? 'n1' : 'n2')).toBe(cid);
    }
  });

  it('returns empty maps for an empty graph', () => {
    const detection = detectCommunities(makeGraph([], []));
    expect(detection.nodeCommunity.size).toBe(0);
    expect(detection.communities.size).toBe(0);
  });

  it('exposes frozen, read-only results', () => {
    const { graph } = twoClusterGraph();
    const detection = detectCommunities(graph);
    expect(Object.isFrozen(detection)).toBe(true);
    expect(Object.isFrozen(detection.nodeCommunity)).toBe(true);
    expect(Object.isFrozen(detection.communities)).toBe(true);
    expect((detection.nodeCommunity as { set?: unknown }).set).toBeUndefined();
    for (const info of detection.communities.values()) expect(Object.isFrozen(info)).toBe(true);
  });

  it('validates options with TypeErrors', () => {
    const { graph } = twoClusterGraph();
    expect(() => detectCommunities(null as unknown as MemoryGraph)).toThrow(TypeError);
    expect(() => detectCommunities(graph, { resolution: 0 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { resolution: Number.NaN })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { resolution: -1 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { minSize: 0 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { minSize: 1.5 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { cohesionThreshold: -0.1 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { cohesionThreshold: 1.5 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { seed: -1 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { seed: 1.5 })).toThrow(TypeError);
    expect(() => detectCommunities(graph, { previous: {} as never })).toThrow(TypeError);
  });
});
