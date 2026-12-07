import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { Entity, SnapshotV2 } from '../../src/shared/contracts';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { computeSystemMapLayout } from '../../src/renderer/modes/system-map-layout';
import { createSystemMapModel } from '../../src/renderer/modes/system-map-model';

const snapshot = baseline as SnapshotV2;
const owner = snapshot.entities.find((entity) => entity.type === 'owner')!;
const domainTemplate = snapshot.entities.find((entity) => entity.type === 'domain')!;
const repositoryTemplate = snapshot.entities.find((entity) => entity.type === 'repository')!;
const artifactTemplate = snapshot.entities.find((entity) => entity.type === 'artifact')!;
const relationshipTemplate = snapshot.relationships[0]!;

function domain(id: string, label: string): Entity {
  return { ...domainTemplate, id, label, sourceRef: `source:${id}` };
}

function repository(id: string, domainId: string): Entity {
  return { ...repositoryTemplate, id, domainId, label: id, sourceRef: `source:${id}` };
}

function child(id: string, domainId: string, repositoryId: string): Entity {
  return { ...artifactTemplate, id, domainId, repositoryId, label: id, sourceRef: `source:${id}` };
}

describe('System Map reference model', () => {
  it('materializes every real entity and valid relationship without fabricated counts', () => {
    const model = createSystemMapModel(snapshot, createInitialExplorerState({ mode: 'blueprint' }));

    expect(model.core.entity.label).toBe('fatalatra');
    expect(model.sectors.map((sector) => sector.label)).toEqual([
      'AI / Memory',
      'GHOST / GLC',
      'Products',
      'Trading',
    ]);
    expect(model.nodes).toHaveLength(snapshot.entities.length);
    expect(model.relationships).toHaveLength(snapshot.relationships.length);
    expect(model.counts).toEqual({ entities: 79, relationships: 83 });
    expect(new Set(model.nodes.map((node) => node.entity.id))).toEqual(
      new Set(snapshot.entities.map((entity) => entity.id)),
    );
  });

  it('prioritizes selected, hovered, pinned, and temporarily revealed entities', () => {
    const repository = snapshot.entities.find((entity) => entity.label === 'signal-platform')!;
    const model = createSystemMapModel(snapshot, createInitialExplorerState({
      mode: 'blueprint',
      selectedEntityId: repository.id,
      hoveredEntityId: repository.id,
      savedPinIds: [repository.id],
      temporaryRevealEntityId: repository.id,
    }));

    expect(model.nodes.find((node) => node.id === repository.id)).toMatchObject({
      selected: true,
      hovered: true,
      pinned: true,
      prioritized: true,
    });
  });

  it('aggregates unknown and duplicate domains with their source IDs and counts', () => {
    const unknown = Array.from({ length: 9 }, (_, index) => domain(`domain:unknown-${index}`, `Unknown ${index}`));
    const unknownRepositories = unknown.map((item, index) => repository(`repository:unknown-${index}`, item.id));
    const duplicates = [domain('domain:ai-z', 'AI'), domain('domain:ai-a', 'AI')];
    const model = createSystemMapModel({
      ...snapshot,
      entities: [owner, ...unknown, ...unknownRepositories, ...duplicates],
      relationships: [],
    }, createInitialExplorerState({ mode: 'blueprint' }));
    const aggregate = model.sectors.find((sector) => sector.id === 'system:other-domains')!;

    expect(model.sectors.map((sector) => sector.id)).toContain('domain:ai-a');
    expect(model.sectors.map((sector) => sector.id)).not.toContain('domain:ai-z');
    expect(aggregate.sourceSectorIds).toEqual([
      'domain:ai-z',
      ...unknown.map((item) => item.id),
    ].sort());
    expect(aggregate.repositoryCount).toBe(9);
    expect(aggregate.childEntityCount).toBe(0);
    expect(aggregate.relationshipCount).toBe(0);
  });

  it('removes collapsed domain descendants from nodes and layout geometry', () => {
    const collapsedDomain = domain('domain:unknown', 'Unknown');
    const collapsedRepository = repository('repository:unknown', collapsedDomain.id);
    const collapsedChild = child('artifact:unknown', collapsedDomain.id, collapsedRepository.id);
    const model = createSystemMapModel({
      ...snapshot,
      entities: [owner, collapsedDomain, collapsedRepository, collapsedChild],
      relationships: [],
    }, createInitialExplorerState({ mode: 'blueprint' }));
    const layout = computeSystemMapLayout(model);
    const aggregate = model.sectors.find((sector) => sector.id === 'system:other-domains')!;

    expect(model.nodes.map((node) => node.id)).not.toContain(collapsedDomain.id);
    expect(model.nodes.map((node) => node.id)).not.toContain(collapsedRepository.id);
    expect(model.nodes.map((node) => node.id)).not.toContain(collapsedChild.id);
    expect(layout.nodeById[collapsedDomain.id]).toBeUndefined();
    expect(layout.nodeById[collapsedRepository.id]).toBeUndefined();
    expect(layout.nodeById[collapsedChild.id]).toBeUndefined();
    expect(aggregate).toMatchObject({ repositoryCount: 1, childEntityCount: 1 });
    expect(aggregate.repositoryIds).toEqual([collapsedRepository.id]);
    expect(aggregate.childEntityIds).toEqual([collapsedChild.id]);
  });

  it('counts a relationship between collapsed sectors once in the aggregate', () => {
    const leftDomain = domain('domain:unknown-left', 'Unknown left');
    const rightDomain = domain('domain:unknown-right', 'Unknown right');
    const leftRepository = repository('repository:unknown-left', leftDomain.id);
    const rightRepository = repository('repository:unknown-right', rightDomain.id);
    const relationship = {
      ...relationshipTemplate,
      id: 'relationship:collapsed-cross-sector',
      source: leftRepository.id,
      target: rightRepository.id,
    };
    const model = createSystemMapModel({
      ...snapshot,
      entities: [owner, leftDomain, rightDomain, leftRepository, rightRepository],
      relationships: [relationship],
    }, createInitialExplorerState({ mode: 'blueprint' }));

    expect(model.sectors.find((sector) => sector.id === 'system:other-domains')?.relationshipCount).toBe(1);
  });

  it('keeps orphan entities and reports invalid relationship endpoints', () => {
    const orphan = { ...snapshot.entities.find((entity) => entity.type === 'artifact')!, id: 'artifact:orphan', repositoryId: undefined, domainId: undefined };
    const invalidRelationship = { ...snapshot.relationships[0], id: 'relationship:invalid', source: 'missing:source' };
    const model = createSystemMapModel({
      ...snapshot,
      entities: [...snapshot.entities, orphan],
      relationships: [...snapshot.relationships, invalidRelationship],
    }, createInitialExplorerState({ mode: 'blueprint' }));

    expect(model.nodes.some((node) => node.id === orphan.id)).toBe(true);
    expect(model.diagnostics.orphanEntityIds).toContain(orphan.id);
    expect(model.diagnostics.invalidRelationshipIds).toContain(invalidRelationship.id);
    expect(model.relationships).toHaveLength(snapshot.relationships.length);
  });

  it('honors repository filters while retaining structural anchors', () => {
    const repository = snapshot.entities.find((entity) => entity.label === 'signal-platform')!;
    const model = createSystemMapModel(snapshot, createInitialExplorerState({
      mode: 'blueprint',
      filters: { domains: [], repositories: [repository.id], types: [] },
    }));

    expect(model.nodes.find((node) => node.id === repository.id)?.visible).toBe(true);
    expect(model.nodes.find((node) => node.entity.type === 'owner')?.visible).toBe(true);
    expect(model.nodes.filter((node) => node.entity.type === 'repository' && node.visible).map((node) => node.id)).toEqual([repository.id]);
    expect(model.nodes.filter((node) => node.entity.type === 'file' && node.visible).every((node) => node.repositoryId === repository.id)).toBe(true);
    expect(model.nodes.filter((node) => node.kind === 'entity' && node.visible).every((node) => node.repositoryId === repository.id)).toBe(true);
  });

  it('honors structural repository scope and preserves selected reveal', () => {
    const repository = snapshot.entities.find((entity) => entity.label === 'signal-platform')!;
    const outside = snapshot.entities.find((entity) => entity.type === 'artifact' && entity.repositoryId !== repository.id)!;
    const model = createSystemMapModel(snapshot, createInitialExplorerState({
      mode: 'blueprint',
      selectedEntityId: outside.id,
      structuralScope: { kind: 'repository', id: repository.id },
    }));

    expect(model.nodes.find((node) => node.id === outside.id)?.visible).toBe(true);
    expect(model.nodes.find((node) => node.entity.type === 'owner')?.visible).toBe(true);
    expect(model.nodes.find((node) => node.entity.type === 'domain' && node.id === repository.domainId)?.visible).toBe(true);
    expect(model.nodes.filter((node) => node.kind === 'entity' && node.visible && node.id !== outside.id).every((node) => node.repositoryId === repository.id)).toBe(true);
  });
});
