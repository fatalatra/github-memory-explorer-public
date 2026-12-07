import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { Entity, SnapshotV2 } from '../../src/shared/contracts';
import { computeLayoutMaps } from '../../src/shared/compute-layouts';
import {
  BRANCH_COLORS,
  MODE_PRESENTATION_LABELS,
  resolveEntityBranchColor,
  resolveRelationshipBranchColor,
} from '../../src/renderer/graph/mode-visual-language';

const snapshot = baseline as SnapshotV2;
const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));

function find(type: Entity['type'], label: string): Entity {
  const entity = snapshot.entities.find((candidate) => (
    candidate.type === type && candidate.label === label
  ));
  if (entity === undefined) throw new Error(`Missing fixture entity ${type}:${label}`);
  return entity;
}

describe('approved graph presentation language', () => {
  it('presents product layout keys as Orbit Map and System Map', () => {
    expect(MODE_PRESENTATION_LABELS).toEqual({
      galaxy: 'Orbit Map',
      blueprint: 'System Map',
    });
  });

  it('keeps every repository and descendant on its branch hue', () => {
    const cases = [
      ['ghost-all', BRANCH_COLORS.ghost],
      ['signal-platform', BRANCH_COLORS.trading],
      ['ai-sync', BRANCH_COLORS.aiMemory],
      ['coachapp', BRANCH_COLORS.products],
    ] as const;

    for (const [label, expected] of cases) {
      const repository = find('repository', label);
      expect(resolveEntityBranchColor(repository, entitiesById), label).toBe(expected);
      const descendant = snapshot.entities.find((entity) => entity.repositoryId === repository.id);
      if (descendant !== undefined) {
        expect(resolveEntityBranchColor(descendant, entitiesById), `${label} descendant`).toBe(expected);
      }
    }
  });

  it('colors owner-to-domain and in-branch relationships with the branch hue', () => {
    const ghostDomain = find('domain', 'GHOST / GLC');
    const ghostRepository = find('repository', 'ghost-all');
    const relationship = snapshot.relationships.find((candidate) => (
      candidate.source === ghostDomain.id && candidate.target === ghostRepository.id
    ));
    if (relationship === undefined) throw new Error('Missing GHOST relationship fixture');

    expect(resolveRelationshipBranchColor(relationship, entitiesById)).toBe(BRANCH_COLORS.ghost);
  });
});

describe('approved deterministic compositions', () => {
  it('keeps the owner at the center of Orbit and System maps', () => {
    const owner = find('owner', 'fatalatra');
    const layouts = computeLayoutMaps(snapshot.entities, snapshot.relationships);

    expect(layouts.galaxy[owner.id]).toEqual({ x: 0, y: 0 });
    expect(layouts.blueprint[owner.id]).toEqual({ x: 0, y: 0 });
  });

  it('places domains on distinct orbit and system axes with finite descendants', () => {
    const layouts = computeLayoutMaps(snapshot.entities, snapshot.relationships);
    const domains = snapshot.entities.filter((entity) => entity.type === 'domain');
    const orbitPoints = domains.map((domain) => layouts.galaxy[domain.id]);
    const systemPoints = domains.map((domain) => layouts.blueprint[domain.id]);

    expect(new Set(orbitPoints.map((point) => `${point.x}:${point.y}`))).toHaveLength(domains.length);
    expect(new Set(systemPoints.map((point) => `${point.x}:${point.y}`))).toHaveLength(domains.length);
    expect(orbitPoints.every((point) => Math.hypot(point.x, point.y) >= 400)).toBe(true);
    expect(systemPoints.every((point) => Math.abs(point.x) >= 400 && Math.abs(point.y) >= 220)).toBe(true);
    for (const layout of [layouts.galaxy, layouts.blueprint]) {
      expect(Object.values(layout).every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
    }
  });
});
