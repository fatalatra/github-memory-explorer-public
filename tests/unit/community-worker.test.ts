import { describe, expect, it } from 'vitest';
import type { Entity, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { createGraph, type MemoryGraph } from '../../src/renderer/graph/create-graph';
import {
  computeCommunitiesResult,
  SynchronousProjectionWorker,
} from '../../src/renderer/graph/community-worker';
import { ProjectionWorkerClient } from '../../src/renderer/graph/projection-worker';
import type { ProjectionWorkerResult } from '../../src/renderer/graph/render-projection';

function makeGraph(): MemoryGraph {
  const clique = (prefix: string, count: number): string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const a = clique('a', 8);
  const b = clique('b', 8);
  const entities: Entity[] = [...a, ...b].map((id) => ({
    id,
    type: 'module',
    label: `Label ${id}`,
    confidence: 'confirmed',
    sourceRef: `src:${id}`,
  }));
  const relationships: Relationship[] = [];
  let counter = 0;
  for (const ids of [a, b]) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        relationships.push({
          id: `r${counter++}`,
          source: ids[i]!,
          target: ids[j]!,
          type: 'related',
          confidence: 'confirmed',
          sourceRef: 'src:r',
        });
      }
    }
  }
  relationships.push({
    id: 'rx', source: 'a0', target: 'b0', type: 'related', confidence: 'confirmed', sourceRef: 'src:rx',
  });
  const layouts = { galaxy: {}, blueprint: {}, chronicle: {} } as SnapshotV2['layouts'];
  entities.forEach((entity, index) => {
    for (const name of ['galaxy', 'blueprint', 'chronicle'] as const) {
      layouts[name][entity.id] = { x: index, y: index };
    }
  });
  return createGraph({
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt: '2026-01-01T00:00:00.000Z',
    sanitizerVersion: '1',
    entities,
    relationships,
    layouts,
    coverage: {},
  });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

describe('communities worker protocol', () => {
  it('computes a real communities payload for a revision', () => {
    const result = computeCommunitiesResult(makeGraph(), 7);
    expect(result.revision).toBe(7);
    expect(Object.keys(result.communities)).toHaveLength(16);
    const cids = new Set(Object.values(result.communities));
    expect(cids.size).toBe(2);
    expect(result.communityInfo).toBeDefined();
    for (const cid of cids) {
      expect(result.communityInfo![cid]!.size).toBe(8);
      expect(typeof result.communityInfo![cid]!.name).toBe('string');
    }
  });

  it('delivers a community result through ProjectionWorkerClient', async () => {
    const client = new ProjectionWorkerClient(new SynchronousProjectionWorker(makeGraph()));
    expect(client.latest()).toBeUndefined();

    const delivered: ProjectionWorkerResult[] = [];
    client.subscribe((result) => delivered.push(result));
    client.request({ revision: 1, kind: 'orbit-community', entityIds: [] });
    await flush();

    expect(delivered).toHaveLength(1);
    const latest = client.latest()!;
    expect(latest.revision).toBe(1);
    expect(Object.keys(latest.communities)).toHaveLength(16);
    expect(new Set(Object.values(latest.communities)).size).toBe(2);
    expect(Object.isFrozen(latest.communities)).toBe(true);
    expect(Object.isFrozen(latest.communityInfo)).toBe(true);
  });

  it('discards stale revisions superseded while a compute is in flight', async () => {
    const client = new ProjectionWorkerClient(new SynchronousProjectionWorker(makeGraph()));
    const delivered: ProjectionWorkerResult[] = [];
    client.subscribe((result) => delivered.push(result));

    client.request({ revision: 1, kind: 'orbit-community', entityIds: [] });
    client.request({ revision: 2, kind: 'orbit-community', entityIds: [] });
    await flush();

    // The revision-1 response arrives after revision 2 was requested and must
    // be dropped; only the freshest compute reaches subscribers.
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.revision).toBe(2);
    expect(client.latest()!.revision).toBe(2);
  });
});
