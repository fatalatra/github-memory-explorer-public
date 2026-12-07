import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { createAppearanceReducers } from '../../src/renderer/graph/appearance-reducers';
import { RENDER_BUDGETS } from '../../src/renderer/graph/render-projection';
import { materializeOrbit, orbitMaterializationKey } from '../../src/renderer/modes/orbit-materialization';
import type { SnapshotV2 } from '../../src/shared/contracts';

const snapshot = baseline as SnapshotV2;
const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));

function renderedRelationshipIds(result: ReturnType<typeof materializeOrbit>): readonly string[] {
  const visible = new Set(result.nodeIds);
  return snapshot.relationships
    .filter((relationship) => visible.has(relationship.source) && visible.has(relationship.target))
    .map((relationship) => relationship.id)
    .sort();
}

function denseSnapshot(repositoryCount = 720): SnapshotV2 {
  const ownerTemplate = snapshot.entities.find((entity) => entity.type === 'owner')!;
  const domainTemplate = snapshot.entities.find((entity) => entity.type === 'domain')!;
  const repositoryTemplate = snapshot.entities.find((entity) => entity.type === 'repository')!;
  const relationshipTemplate = snapshot.relationships[0]!;
  const owner = { ...ownerTemplate, id: 'owner:orbit', label: 'Orbit owner', domainId: undefined, repositoryId: undefined };
  const domain = { ...domainTemplate, id: 'domain:orbit', label: 'Orbit domain', domainId: undefined, repositoryId: undefined };
  const repositories = Array.from({ length: repositoryCount }, (_, index) => ({
    ...repositoryTemplate,
    id: `repository:orbit-${String(index).padStart(4, '0')}`,
    label: `Orbit repository ${index}`,
    domainId: domain.id,
  }));
  const entities = [owner, domain, ...repositories];
  const relationships = [
    { ...relationshipTemplate, id: 'contains:owner-domain', source: owner.id, target: domain.id, type: 'contains' as const },
    ...repositories.flatMap((repository, index) => [
      { ...relationshipTemplate, id: `contains:domain-${index}`, source: domain.id, target: repository.id, type: 'contains' as const },
      ...(index === 0 ? [] : [{
        ...relationshipTemplate,
        id: `related:hub-${index}`,
        source: repositories[0]!.id,
        target: repository.id,
        type: 'related' as const,
      }]),
      {
        ...relationshipTemplate,
        id: `related:chain-${index}`,
        source: repository.id,
        target: repositories[(index + 1) % repositories.length]!.id,
        type: 'related' as const,
      },
    ]),
  ];
  const point = (id: string) => ({ x: id.length, y: id.length / 2 });
  const layouts = {
    galaxy: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
    blueprint: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
    chronicle: Object.fromEntries(entities.map((entity) => [entity.id, point(entity.id)])),
  };
  return { ...snapshot, entities, relationships, layouts };
}

describe('Orbit materialization', () => {
  it('hides ordinary links in overview and respects the overview budget', () => {
    const result = materializeOrbit(snapshot, createInitialExplorerState(), 'overview');

    expect(result.nodeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.overview.nodes);
    expect(result.edgeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.overview.edges);
    expect(result.labelIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.overview.labels);
    expect(result.edgeIds).toEqual(result.structuralEdgeIds);
    // Overview renders the structural (contains) subset of the induced graph:
    // every rendered edge is contains, and every induced contains edge whose
    // endpoints both made the render set is rendered.
    const visible = new Set(result.nodeIds);
    const inducedContains = snapshot.relationships
      .filter((relationship) => (
        relationship.type === 'contains'
        && visible.has(relationship.source)
        && visible.has(relationship.target)
      ))
      .map((relationship) => relationship.id)
      .sort();
    expect(result.edgeIds).toEqual(inducedContains);
    expect(result.edgeIds.every((id) => snapshot.relationships.find((edge) => edge.id === id)?.type === 'contains')).toBe(true);
  });

  it('keeps a selected child visible while bounding the actual structural render set', () => {
    const selected = snapshot.entities.find((entity) => entity.type === 'artifact')!;
    const result = materializeOrbit(snapshot, createInitialExplorerState({
      selectedEntityId: selected.id,
      focusDepth: 3,
    }), 'focus');

    expect(result.nodeIds).toContain(selected.id);
    expect(result.nodeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.focus.nodes);
    expect(result.edgeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.focus.edges);
    expect(result.labelIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.focus.labels);
    expect(result.edgeIds).toEqual(renderedRelationshipIds(result));
    expect(result.more.hiddenNodeCount).toBe(snapshot.entities.length - result.nodeIds.length);
  });

  it('is stable for hover-only camera updates and returns immutable render data', () => {
    const state = createInitialExplorerState();
    const hovered = createInitialExplorerState({ hoveredEntityId: 'repository:github-memory-explorer' });
    const first = materializeOrbit(snapshot, state, 'structural');
    const second = materializeOrbit(snapshot, state, 'structural');

    expect(orbitMaterializationKey(state)).toBe(orbitMaterializationKey(hovered));
    expect(first).toEqual(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.nodeIds)).toBe(true);
    expect(Object.isFrozen(first.edgeIds)).toBe(true);
    expect(Object.isFrozen(first.labelIds)).toBe(true);
    expect(Object.isFrozen(first.positions)).toBe(true);
    expect(Object.values(first.positions).every(Object.isFrozen)).toBe(true);
    expect(first.nodeIds.every((id) => entitiesById.has(id))).toBe(true);
  });

  it('caps dense structural and focus induced graphs at their actual tier budgets', () => {
    const dense = denseSnapshot();
    const state = createInitialExplorerState({ selectedEntityId: 'repository:orbit-0000' });

    for (const tier of ['structural', 'focus'] as const) {
      const result = materializeOrbit(dense, state, tier);
      const visible = new Set(result.nodeIds);
      const induced = dense.relationships
        .filter((edge) => visible.has(edge.source) && visible.has(edge.target))
        .map((edge) => edge.id)
        .sort();

      expect(result.nodeIds).toContain(state.selectedEntityId);
      expect(result.nodeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS[tier].nodes);
      expect(induced.length).toBeLessThanOrEqual(RENDER_BUDGETS[tier].edges);
      expect(result.edgeIds).toEqual(induced);
      expect(result.labelIds.length).toBeLessThanOrEqual(RENDER_BUDGETS[tier].labels);
    }
  });

  it('keeps every broad search hit even when the normal node and edge budgets are exhausted', () => {
    const dense = denseSnapshot();
    const searchHits = dense.entities
      .filter((entity) => entity.label.includes('Orbit repository'))
      .map((entity) => entity.id)
      .sort();
    const result = materializeOrbit(dense, createInitialExplorerState({
      query: 'Orbit repository',
    }), 'focus');

    expect(searchHits.length).toBeGreaterThan(RENDER_BUDGETS.focus.nodes);
    expect(result.nodeIds).toEqual(expect.arrayContaining(searchHits));
    expect(result.edgeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.focus.edges);

    const inducedOverflow = dense.relationships.find((relationship) => (
      result.nodeIds.includes(relationship.source)
      && result.nodeIds.includes(relationship.target)
      && !result.edgeIds.includes(relationship.id)
    ));
    expect(inducedOverflow).toBeDefined();

    const graph = createGraph(dense);
    const reducers = createAppearanceReducers(
      graph,
      new Set(result.nodeIds),
      {},
      result.labelIds,
      undefined,
      new Set(result.edgeIds),
    );
    expect(reducers.edgeReducer(
      inducedOverflow!.id,
      graph.getEdgeAttributes(inducedOverflow!.id),
    ).hidden).toBe(true);
  });
});
