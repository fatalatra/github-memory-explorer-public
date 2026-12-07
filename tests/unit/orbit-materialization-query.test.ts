import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { materializeOrbit } from '../../src/renderer/modes/orbit-materialization';
import type { SnapshotV2 } from '../../src/shared/contracts';

const template = baseline as SnapshotV2;

function tinySnapshot(): SnapshotV2 {
  const ownerTemplate = template.entities.find((entity) => entity.type === 'owner')!;
  const repositoryTemplate = template.entities.find((entity) => entity.type === 'repository')!;
  const relationshipTemplate = template.relationships[0]!;
  const owner = { ...ownerTemplate, id: 'owner:t', label: 'Owner', domainId: undefined, repositoryId: undefined };
  const repoA = { ...repositoryTemplate, id: 'repository:a', label: 'Repo A', domainId: undefined };
  const repoB = { ...repositoryTemplate, id: 'repository:b', label: 'Repo B', domainId: undefined };
  const entities = [owner, repoA, repoB];
  const relationships = [
    { ...relationshipTemplate, id: 'rel-ab', source: repoA.id, target: repoB.id, type: 'related' as const },
  ];
  const point = (id: string) => ({ x: id.length, y: id.length / 2 });
  const layouts = {
    galaxy: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
    blueprint: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
    chronicle: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
  };
  return { ...template, entities, relationships, layouts };
}

describe('materializeOrbit with extra required ids (query highlight reveal)', () => {
  it('punches query result nodes through the active repository filter', () => {
    const snapshot = tinySnapshot();
    const state = createInitialExplorerState({ filters: { repositories: ['repository:zzz'] } });
    const filtered = materializeOrbit(snapshot, state, 'focus');
    expect(filtered.nodeIds).not.toContain('repository:a');
    expect(filtered.nodeIds).not.toContain('repository:b');

    const revealed = materializeOrbit(
      snapshot,
      state,
      'focus',
      undefined,
      undefined,
      new Set(['repository:a', 'repository:b']),
    );
    expect(revealed.nodeIds).toContain('repository:a');
    expect(revealed.nodeIds).toContain('repository:b');
    expect(revealed.edgeIds).toContain('rel-ab');
  });

  it('never materializes phantom nodes for unknown extra ids', () => {
    const snapshot = tinySnapshot();
    const state = createInitialExplorerState();
    const result = materializeOrbit(
      snapshot,
      state,
      'focus',
      undefined,
      undefined,
      new Set(['repository:ghost']),
    );
    expect(result.nodeIds).not.toContain('repository:ghost');
  });

  it('keeps the render set unchanged when extra ids are omitted', () => {
    const snapshot = tinySnapshot();
    const state = createInitialExplorerState();
    const plain = materializeOrbit(snapshot, state, 'focus');
    const withUndefined = materializeOrbit(snapshot, state, 'focus', undefined, undefined, undefined);
    expect([...withUndefined.nodeIds].sort()).toEqual([...plain.nodeIds].sort());
    expect([...withUndefined.edgeIds].sort()).toEqual([...plain.edgeIds].sort());
  });
});
