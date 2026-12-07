import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import {
  ORBIT_CORE,
  layoutOrbitCommunity,
  layoutOrbitSnapshot,
  type OrbitCommunity,
} from '../../src/renderer/modes/orbit-layout';
import type { SnapshotV2 } from '../../src/shared/contracts';

const snapshot = baseline as SnapshotV2;

function subtract(left: { x: number; y: number }, right: { x: number; y: number }) {
  return { x: left.x - right.x, y: left.y - right.y };
}

function dot(left: { x: number; y: number }, right: { x: number; y: number }): number {
  return left.x * right.x + left.y * right.y;
}

describe('Orbit community layout', () => {
  it('fans every child outward from its own planet', () => {
    const community: OrbitCommunity = {
      core: ORBIT_CORE,
      planetId: 'domain:systems',
      planet: { x: 300, y: 140 },
      children: [
        { id: 'repository:one', rank: 0 },
        { id: 'repository:two', rank: 1 },
        { id: 'module:three', rank: 2 },
        { id: 'artifact:four', rank: 3 },
      ],
    };

    const positions = layoutOrbitCommunity(community);
    const outward = subtract(positions[community.planetId]!, ORBIT_CORE);

    for (const child of community.children) {
      expect(dot(subtract(positions[child.id]!, positions[community.planetId]!), outward)).toBeGreaterThan(0);
    }
  });

  it('uses a deterministic domain ring and keeps every domain child outward', () => {
    const first = layoutOrbitSnapshot(snapshot);
    const second = layoutOrbitSnapshot(structuredClone(snapshot));
    const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));

    expect(first).toEqual(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.values(first).every(Object.isFrozen)).toBe(true);

    for (const entity of snapshot.entities) {
      if (entity.type === 'owner' || entity.type === 'domain' || entity.domainId === undefined) continue;
      const planet = entitiesById.get(entity.domainId);
      if (planet?.type !== 'domain') continue;
      expect(dot(
        subtract(first[entity.id]!, first[planet.id]!),
        subtract(first[planet.id]!, ORBIT_CORE),
      )).toBeGreaterThan(0);
    }
  });

  it('keeps renderer-owned geometry deterministic across input order', () => {
    const reversed = {
      ...snapshot,
      entities: [...snapshot.entities].reverse(),
      relationships: [...snapshot.relationships].reverse(),
    };

    expect(layoutOrbitSnapshot(reversed)).toEqual(layoutOrbitSnapshot(snapshot));
  });
});
