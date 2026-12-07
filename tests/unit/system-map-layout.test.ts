import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { Entity, SnapshotV2 } from '../../src/shared/contracts';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import type { SystemMapModel, SystemMapSector } from '../../src/renderer/modes/system-map-model';
import { computeSystemMapLayout, resolveSystemMapDetailLevel } from '../../src/renderer/modes/system-map-layout';
import { createSystemMapModel } from '../../src/renderer/modes/system-map-model';
import { createSystemMapGrowthSnapshot } from '../fixtures/system-map-growth';

const snapshot = baseline as SnapshotV2;
const owner = snapshot.entities.find((entity) => entity.type === 'owner')!;
const domainTemplate = snapshot.entities.find((entity) => entity.type === 'domain')!;
const repositoryTemplate = snapshot.entities.find((entity) => entity.type === 'repository')!;

function sector(id: string, label: string): SystemMapSector {
  return {
    id,
    label,
    color: '#7f8ca0',
    domainEntityId: undefined,
    repositoryIds: [],
    childEntityIds: [],
    relationshipCount: 0,
  };
}

function domain(id: string, label: string): Entity {
  return { ...domainTemplate, id, label, sourceRef: `source:${id}` };
}

function repository(id: string, domainId: string): Entity {
  return { ...repositoryTemplate, id, domainId, label: id, sourceRef: `source:${id}` };
}

function modelForDomains(domains: readonly Entity[], repositories: readonly Entity[] = []): SystemMapModel {
  return createSystemMapModel({
    ...snapshot,
    entities: [owner, ...domains, ...repositories],
    relationships: [],
  }, createInitialExplorerState({ mode: 'blueprint' }));
}

describe('System Map layout', () => {
  const model = createSystemMapModel(snapshot, createInitialExplorerState({ mode: 'blueprint' }));

  it('resolves drill detail from scope and selection instead of camera scale', () => {
    expect(resolveSystemMapDetailLevel({})).toBe('overview');
    expect(resolveSystemMapDetailLevel({ selectedKind: 'sector' })).toBe('branches');
    expect(resolveSystemMapDetailLevel({ structuralScope: { kind: 'domain' } })).toBe('branches');
    expect(resolveSystemMapDetailLevel({ structuralScope: { kind: 'repository' } })).toBe('details');
    expect(resolveSystemMapDetailLevel({ selectedKind: 'repository' })).toBe('details');
  });

  it('assigns finite coordinates to structural nodes and repeats exactly', () => {
    const first = computeSystemMapLayout(model);
    const second = computeSystemMapLayout(model);

    expect(first).toEqual(second);
    const structural = model.nodes.filter((node) => (
      node.kind === 'core' || node.kind === 'sector' || node.kind === 'repository'
    ));
    expect(Object.keys(first.nodeById).length).toBeGreaterThanOrEqual(1 + model.sectors.length);
    expect(Object.values(first.nodeById).every((node) => (
      Number.isFinite(node.x) && Number.isFinite(node.y)
    ))).toBe(true);
    expect(Object.values(first.nodeById).every((node) => node.kind !== 'entity')).toBe(true);
    expect(structural.length).toBeGreaterThan(0);
  });

  it('maps named domains to balanced stable slots around the core', () => {
    const layout = computeSystemMapLayout(model);
    const byLabel = new Map(model.sectors.map((item) => [item.label, item.id]));
    const core = layout.nodeById[model.core.id];

    expect(core).toMatchObject({ x: 500, y: 330 });
    expect(layout.nodeById[byLabel.get('AI / Memory')!]).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
    expect(layout.nodeById[byLabel.get('AI / Memory')!].x).toBeLessThan(core.x);
    expect(layout.nodeById[byLabel.get('AI / Memory')!].y).toBeLessThan(core.y);
    expect(layout.nodeById[byLabel.get('Trading')!]).toMatchObject({ y: core.y });
    expect(layout.nodeById[byLabel.get('Trading')!].x).toBeLessThan(core.x);
    expect(layout.nodeById[byLabel.get('GHOST / GLC')!].x).toBeGreaterThan(core.x);
    expect(layout.nodeById[byLabel.get('GHOST / GLC')!].y).toBeLessThan(core.y);
    expect(layout.nodeById[byLabel.get('Products')!].x).toBeGreaterThan(core.x);
    expect(layout.nodeById[byLabel.get('Products')!].y).toBeGreaterThan(core.y);
  });

  it('collapses nine unknown domains into one bounded Other domains card without layout overlap', () => {
    const unknown = Array.from({ length: 9 }, (_, index) => domain(`domain:unknown-${index}`, `Unknown ${index}`));
    const first = computeSystemMapLayout(modelForDomains(unknown));
    const second = computeSystemMapLayout(modelForDomains([...unknown].reverse()));
    const cards = [first.nodeById[model.core.id], ...first.sectors];

    expect(first.sectors.map((item) => item.id)).toEqual(['system:other-domains']);
    expect(second.nodeById['system:other-domains']).toEqual(first.nodeById['system:other-domains']);
    for (const card of cards) {
      expect(card.x - card.width / 2).toBeGreaterThanOrEqual(0);
      expect(card.y - card.height / 2).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width / 2).toBeLessThanOrEqual(1000);
      expect(card.y + card.height / 2).toBeLessThanOrEqual(660);
    }
    for (const [index, card] of cards.entries()) {
      for (const other of cards.slice(index + 1)) {
        const separated = card.x + card.width / 2 <= other.x - other.width / 2
          || other.x + other.width / 2 <= card.x - card.width / 2
          || card.y + card.height / 2 <= other.y - other.height / 2
          || other.y + other.height / 2 <= card.y - card.height / 2;
        expect(separated).toBe(true);
      }
    }
  });

  it('uses the canonical domain IDs and aggregates duplicate semantic matches independent of input order', () => {
    const duplicates = [
      domain('domain:ghost-z', 'GHOST'),
      domain('domain:ai-z', 'AI'),
      domain('domain:ghost-a', 'GHOST'),
      domain('domain:ai-a', 'AI'),
    ];
    const first = computeSystemMapLayout(modelForDomains(duplicates));
    const second = computeSystemMapLayout(modelForDomains([...duplicates].reverse()));

    expect(first.nodeById['domain:ai-a']).toMatchObject({ x: 190, y: 155 });
    expect(first.nodeById['domain:ghost-a']).toMatchObject({ x: 810, y: 155 });
    expect(first.nodeById['system:other-domains']).toBeDefined();
    expect(second).toEqual(first);
  });

  it('keeps overview fit bounds stable when leaf entities grow twentyfold', () => {
    const grown = createSystemMapGrowthSnapshot(snapshot, 20);
    const grownModel = createSystemMapModel(grown, createInitialExplorerState({ mode: 'blueprint' }));
    const layout = computeSystemMapLayout(grownModel);

    // Overview ignores leaf entities — canvas stays structural.
    expect(Object.values(layout.nodeById).every((node) => node.kind !== 'entity')).toBe(true);
    expect(layout.fitBounds.width).toBeLessThanOrEqual(layout.bounds.width);
    expect(layout.fitBounds.height).toBeLessThanOrEqual(layout.bounds.height);
  });

  it('focuses one domain into a non-overlapping repository grid and drops other sectors', () => {
    const trading = model.sectors.find((item) => item.label === 'Trading')!;
    const layout = computeSystemMapLayout(model, undefined, { focusSectorId: trading.id, detailLevel: 'branches' });
    const sectorIds = layout.sectors.map((item) => item.id);
    expect(sectorIds).toEqual([trading.id]);

    const entityNodes = Object.values(layout.nodeById).filter((node) => node.kind === 'entity');
    expect(entityNodes).toHaveLength(0);

    const repoNodes = trading.repositoryIds
      .map((id) => layout.nodeById[id])
      .filter((node): node is NonNullable<typeof node> => node !== undefined);
    expect(repoNodes.length).toBeGreaterThan(0);
    for (const [index, card] of repoNodes.entries()) {
      for (const other of repoNodes.slice(index + 1)) {
        const separated = card.x + card.width / 2 <= other.x - other.width / 2
          || other.x + other.width / 2 <= card.x - card.width / 2
          || card.y + card.height / 2 <= other.y - other.height / 2
          || other.y + other.height / 2 <= card.y - card.height / 2;
        expect(separated).toBe(true);
      }
    }
  });

  it('details for one repository places a non-overlapping entity panel without dumping the whole sector', () => {
    const trading = model.sectors.find((item) => item.label === 'Trading')!;
    const repositoryId = trading.repositoryIds[0]!;
    const layout = computeSystemMapLayout(model, undefined, {
      focusSectorId: repositoryId,
      detailLevel: 'details',
      scopedRepositoryId: repositoryId,
    });
    const repos = Object.values(layout.nodeById).filter((node) => node.kind === 'repository');
    expect(repos).toHaveLength(1);
    expect(repos[0]?.id).toBe(repositoryId);

    const entities = Object.values(layout.nodeById).filter((node) => node.kind === 'entity');
    expect(entities.length).toBeGreaterThan(0);
    expect(entities.length).toBeLessThanOrEqual(24);
    for (const [index, card] of entities.entries()) {
      for (const other of entities.slice(index + 1)) {
        const separated = card.x + card.width / 2 <= other.x - other.width / 2
          || other.x + other.width / 2 <= card.x - card.width / 2
          || card.y + card.height / 2 <= other.y - other.height / 2
          || other.y + other.height / 2 <= card.y - card.height / 2;
        expect(separated).toBe(true);
      }
    }
  });

  it('includes a synthetic unassigned sector in camera bounds', () => {
    const unassigned = sector('system:unassigned', 'UNASSIGNED');
    const domain = model.sectors.find((sector) => sector.domainEntityId !== undefined)!;
    const core = model.core;
    const domainNode = model.nodes.find((node) => node.id === domain.id)!;
    const orphanModel: SystemMapModel = {
      ...model,
      nodes: [core, domainNode],
      sectors: [domain, unassigned],
      relationships: [],
    };
    const layout = computeSystemMapLayout(orphanModel);

    const node = layout.nodeById['system:unassigned'];
    expect(node).toBeDefined();
    expect(node.x - node.width / 2).toBeGreaterThanOrEqual(layout.fitBounds.x);
    expect(node.y - node.height / 2).toBeGreaterThanOrEqual(layout.fitBounds.y);
    expect(node.x + node.width / 2).toBeLessThanOrEqual(layout.fitBounds.x + layout.fitBounds.width);
    expect(node.y + node.height / 2).toBeLessThanOrEqual(layout.fitBounds.y + layout.fitBounds.height);
  });
});
