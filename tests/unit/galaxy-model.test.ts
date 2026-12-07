import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { getNeighborhood } from '../../src/renderer/graph/neighborhood';
import {
  GALAXY_ACTIVITY_RATIO,
  GALAXY_STRUCTURE_RATIO,
  materializeGalaxy,
} from '../../src/renderer/modes/galaxy-model';
import type { Entity, EntityType, SnapshotV2 } from '../../src/shared/contracts';

const snapshot = baseline as SnapshotV2;
const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));
const repositories = snapshot.entities.filter((entity) => entity.type === 'repository');
const hiddenArtifact = snapshot.entities.find((entity) => entity.type === 'artifact')!;
const hiddenEvent = snapshot.entities.find((entity) => (
  entity.type === 'commit'
  || entity.type === 'issue'
  || entity.type === 'pullRequest'
  || entity.type === 'activityBucket'
))!;

function visibleTypes(ids: ReadonlySet<string>): EntityType[] {
  return [...ids].map((id) => entitiesById.get(id)!.type);
}

function repositoryFor(entity: Entity): Entity {
  const repositoryId = entity.type === 'repository' ? entity.id : entity.repositoryId;
  const repository = repositoryId === undefined ? undefined : entitiesById.get(repositoryId);
  if (repository?.type !== 'repository') throw new Error(`No repository for ${entity.id}`);
  return repository;
}

function unrelatedRepository(...excludedIds: readonly string[]): Entity {
  const repository = repositories.find((candidate) => !excludedIds.includes(candidate.id));
  if (!repository) throw new Error('The fixture needs an unrelated repository');
  return repository;
}

describe('Galaxy materialization', () => {
  it('keeps the global owner/domain/repository atlas at overview LOD', () => {
    const result = materializeGalaxy(snapshot, createInitialExplorerState(), 1);
    const types = visibleTypes(result.visibleIds);

    expect(types).toEqual(expect.arrayContaining(['owner', 'domain', 'repository']));
    expect(types).not.toEqual(expect.arrayContaining([
      'module', 'artifact', 'file', 'commit', 'issue', 'pullRequest', 'activityBucket',
    ]));
    expect(result.focusActive).toBe(false);
  });

  it('uses inclusive exact camera thresholds for structure and recent activity', () => {
    const state = createInitialExplorerState();

    expect(materializeGalaxy(snapshot, state, GALAXY_STRUCTURE_RATIO + 0.000001)
      .visibleIds.has(hiddenArtifact.id)).toBe(false);
    expect(materializeGalaxy(snapshot, state, GALAXY_STRUCTURE_RATIO)
      .visibleIds.has(hiddenArtifact.id)).toBe(true);
    expect(materializeGalaxy(snapshot, state, GALAXY_ACTIVITY_RATIO + 0.000001)
      .visibleIds.has(hiddenEvent.id)).toBe(false);
    expect(materializeGalaxy(snapshot, state, GALAXY_ACTIVITY_RATIO)
      .visibleIds.has(hiddenEvent.id)).toBe(true);
  });

  it('materializes a selected LOD-hidden entity with one-hop context without moving it', () => {
    const graph = createGraph(snapshot);
    const oneHop = getNeighborhood(graph, hiddenArtifact.id, 1).nodeIds;
    const result = materializeGalaxy(snapshot, createInitialExplorerState({
      selectedEntityId: hiddenArtifact.id,
    }), 1);

    expect(result.visibleIds.has(hiddenArtifact.id)).toBe(true);
    expect([...oneHop].every((id) => result.visibleIds.has(id))).toBe(true);
    expect(result.layout[hiddenArtifact.id]).toEqual(snapshot.layouts.galaxy[hiddenArtifact.id]);
  });

  it('temporarily reveals an entity and one-hop context outside repository filters', () => {
    const revealedRepository = repositoryFor(hiddenArtifact);
    const filteredRepository = unrelatedRepository(revealedRepository.id);
    const hiddenRepository = unrelatedRepository(revealedRepository.id, filteredRepository.id);
    const graph = createGraph(snapshot);
    const oneHop = getNeighborhood(graph, hiddenArtifact.id, 1).nodeIds;
    const state = createInitialExplorerState({
      filters: { repositories: [filteredRepository.id] },
      temporaryRevealEntityId: hiddenArtifact.id,
    });
    const beforeFilters = structuredClone(state.filters);
    const result = materializeGalaxy(snapshot, state, 1);

    expect(result.visibleIds.has(filteredRepository.id)).toBe(true);
    expect(result.visibleIds.has(hiddenArtifact.id)).toBe(true);
    expect([...oneHop].every((id) => result.visibleIds.has(id))).toBe(true);
    expect(result.visibleIds.has(hiddenRepository.id)).toBe(false);
    expect(state.filters).toEqual(beforeFilters);
    expect(result.layout).toEqual(snapshot.layouts.galaxy);
  });

  it('filters repositories while retaining owner and the selected repository domain', () => {
    const repository = repositories.find((candidate) => candidate.domainId !== undefined)!;
    const otherRepository = unrelatedRepository(repository.id);
    const result = materializeGalaxy(snapshot, createInitialExplorerState({
      filters: { repositories: [repository.id] },
    }), 1);

    expect(result.visibleIds.has(repository.id)).toBe(true);
    expect(result.visibleIds.has(otherRepository.id)).toBe(false);
    expect(result.visibleIds.has(repository.domainId!)).toBe(true);
    expect(visibleTypes(result.visibleIds)).toContain('owner');
    expect(result.layout).toEqual(snapshot.layouts.galaxy);
  });

  it('uses shared neighborhoods for depth 2, 3, and all with a fixed breadcrumb', () => {
    const graph = createGraph(snapshot);
    const selected = repositories
      .map((entity) => ({ entity, size: getNeighborhood(graph, entity.id, 3).nodeIds.size }))
      .sort((left, right) => right.size - left.size)[0].entity;
    const overview = materializeGalaxy(snapshot, createInitialExplorerState({
      selectedEntityId: selected.id,
    }), 1);
    const breadcrumbIds = overview.breadcrumb.map((item) => item.id);

    expect([...getNeighborhood(graph, selected.id, 1).nodeIds]
      .every((id) => overview.visibleIds.has(id))).toBe(true);

    for (const depth of [2, 3, 'all'] as const) {
      const result = materializeGalaxy(snapshot, createInitialExplorerState({
        selectedEntityId: selected.id,
        focusDepth: depth,
      }), 1);
      expect([...result.visibleIds]).toEqual([...getNeighborhood(graph, selected.id, depth).nodeIds]);
      expect(result.breadcrumb.map((item) => item.id)).toEqual(breadcrumbIds);
      expect(result.focusActive).toBe(true);
    }
  });

  it('ignores a missing selection without throwing or collapsing the global atlas', () => {
    const result = materializeGalaxy(snapshot, createInitialExplorerState({
      selectedEntityId: 'repository:missing',
      focusDepth: 3,
    }), 1);

    expect(result.visibleIds.has('repository:missing')).toBe(false);
    expect(result.breadcrumb).toEqual([]);
    expect(visibleTypes(result.visibleIds)).toEqual(expect.arrayContaining([
      'owner', 'domain', 'repository',
    ]));
    expect(result.focusActive).toBe(false);
  });

  it('returns deterministic deeply frozen coordinates, labels, and breadcrumb data', () => {
    const source = structuredClone(snapshot);
    const selected = hiddenArtifact;
    const state = createInitialExplorerState({ selectedEntityId: selected.id });
    const first = materializeGalaxy(source, state, GALAXY_STRUCTURE_RATIO);
    const second = materializeGalaxy(source, state, GALAXY_STRUCTURE_RATIO);
    const originalX = first.layout[selected.id].x;
    const selectedLabelIndex = first.labels.findIndex((label) => label.id === selected.id);
    const repositoryLabelIndex = first.labels.findIndex((label) => label.type === 'repository');
    const domainLabelIndex = first.labels.findIndex((label) => label.type === 'domain');

    source.layouts.galaxy[selected.id].x += 1000;

    expect(first).toEqual(second);
    expect(first.layout[selected.id].x).toBe(originalX);
    expect(selectedLabelIndex).toBe(0);
    expect(repositoryLabelIndex).toBeLessThan(domainLabelIndex);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.layout)).toBe(true);
    expect(Object.values(first.layout).every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(first.labels)).toBe(true);
    expect(first.labels.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(first.breadcrumb)).toBe(true);
    expect(first.breadcrumb.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(first.visibleIds)).toBe(true);
    expect('add' in first.visibleIds).toBe(false);
  });

  it('publishes frozen forced labels in selected, repository, domain order without globally forcing children', () => {
    const selected = hiddenArtifact;
    const result = materializeGalaxy(snapshot, createInitialExplorerState({
      selectedEntityId: selected.id,
    }), GALAXY_STRUCTURE_RATIO);
    const forcedTypes = result.forcedLabelIds.map((id) => entitiesById.get(id)!.type);
    const selectedIndex = result.forcedLabelIds.indexOf(selected.id);
    const repositoryIndices = result.forcedLabelIds
      .map((id, index) => ({ index, type: entitiesById.get(id)!.type }))
      .filter((item) => item.type === 'repository')
      .map((item) => item.index);
    const domainIndices = result.forcedLabelIds
      .map((id, index) => ({ index, type: entitiesById.get(id)!.type }))
      .filter((item) => item.type === 'domain')
      .map((item) => item.index);
    const unselectedStructure = [...result.visibleIds].find((id) => {
      const type = entitiesById.get(id)!.type;
      return id !== selected.id && (type === 'module' || type === 'artifact');
    });

    expect(selectedIndex).toBe(0);
    expect(repositoryIndices.length).toBeGreaterThan(0);
    expect(domainIndices.length).toBeGreaterThan(0);
    expect(Math.max(...repositoryIndices)).toBeLessThan(Math.min(...domainIndices));
    expect(forcedTypes.every((type, index) => (
      result.forcedLabelIds[index] === selected.id || type === 'repository' || type === 'domain'
    ))).toBe(true);
    expect(unselectedStructure).toBeDefined();
    expect(result.labelIds.has(unselectedStructure!)).toBe(true);
    expect(result.forcedLabelIds).not.toContain(unselectedStructure);
    expect(Object.isFrozen(result.forcedLabelIds)).toBe(true);
  });
});
