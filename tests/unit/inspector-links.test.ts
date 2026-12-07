import { describe, expect, it } from 'vitest';
import {
  buildInspectorLinksIndex,
  getInspectorLinksIndex,
  groupInspectorLinks,
  resolveInspectorLinks,
  type InspectorLinkLike,
} from '../../src/renderer/graph/inspector-links';
import type { Confidence, Entity, Relationship } from '../../src/shared/contracts';

let sequence = 0;
function rel(
  source: string,
  target: string,
  overrides: Partial<Pick<Relationship, 'id' | 'type' | 'confidence' | 'sourceRef'>> = {},
): Relationship {
  sequence += 1;
  return {
    id: overrides.id ?? `edge:${sequence}`,
    source,
    target,
    type: overrides.type ?? 'contains',
    // 'confidence' in overrides — чтобы явный undefined (AMBIGUOUS) не заменялся дефолтом.
    confidence: 'confidence' in overrides ? (overrides.confidence as Confidence) : 'confirmed',
    sourceRef: overrides.sourceRef ?? `source:${String(sequence).padStart(20, '0')}`,
  };
}

function entity(id: string, label = id): Entity {
  return {
    id,
    type: 'repository',
    label,
    confidence: 'confirmed',
    sourceRef: 'source:00000000000000000000',
  };
}

function byId(id: string): ReadonlyMap<string, Entity> {
  return new Map([[id, entity(id)]]);
}

describe('buildInspectorLinksIndex (O(E) build, O(1) lookup)', () => {
  it('splits outbound and inbound relationships per entity, preserving input order', () => {
    const r1 = rel('a', 'b');
    const r2 = rel('b', 'a');
    const r3 = rel('a', 'c');
    const index = buildInspectorLinksIndex([r1, r2, r3]);

    expect(index.linksFor('a').outbound).toEqual([r1, r3]);
    expect(index.linksFor('a').inbound).toEqual([r2]);
    expect(index.linksFor('b').outbound).toEqual([r2]);
    expect(index.linksFor('b').inbound).toEqual([r1]);
    expect(index.linksFor('c').outbound).toEqual([]);
    expect(index.linksFor('c').inbound).toEqual([r3]);
    expect(index.size).toBe(3);
  });

  it('returns shared empty buckets for unknown ids and an empty input', () => {
    const empty = buildInspectorLinksIndex([]);
    expect(empty.size).toBe(0);
    expect(empty.linksFor('ghost')).toEqual({ outbound: [], inbound: [] });

    const index = buildInspectorLinksIndex([rel('a', 'b')]);
    const first = index.linksFor('ghost');
    expect(first.outbound).toEqual([]);
    expect(first.inbound).toEqual([]);
    expect(index.linksFor('other-ghost')).toBe(first);
  });

  it('indexes a self-loop into both buckets (legacy App.tsx semantics)', () => {
    const loop = rel('a', 'a');
    const index = buildInspectorLinksIndex([loop]);
    expect(index.linksFor('a').outbound).toEqual([loop]);
    expect(index.linksFor('a').inbound).toEqual([loop]);
    expect(index.size).toBe(1);
  });

  it('keeps duplicate relationships (same endpoints, distinct ids) in input order', () => {
    const d1 = rel('a', 'b', { type: 'references' });
    const d2 = rel('a', 'b', { type: 'references' });
    const index = buildInspectorLinksIndex([d1, d2]);
    expect(index.linksFor('a').outbound).toEqual([d1, d2]);
    expect(index.linksFor('b').inbound).toEqual([d1, d2]);
  });

  it('does not mutate the input array and is deterministic across builds', () => {
    const relationships = Object.freeze([rel('a', 'b'), rel('c', 'a'), rel('a', 'a')]);
    const snapshot = [...relationships];
    const first = buildInspectorLinksIndex(relationships);
    const second = buildInspectorLinksIndex(relationships);

    expect([...relationships]).toEqual(snapshot);
    expect(first.linksFor('a').outbound.map((r) => r.id))
      .toEqual(second.linksFor('a').outbound.map((r) => r.id));
    expect(first.linksFor('a').inbound.map((r) => r.id))
      .toEqual(second.linksFor('a').inbound.map((r) => r.id));
  });

  it('handles a 50k-edge graph: build once, repeated lookups stay correct', () => {
    const count = 50_000;
    const relationships: Relationship[] = [];
    for (let i = 0; i < count; i += 1) {
      relationships.push(rel(`node:${i % 5000}`, `node:${(i * 7 + 1) % 5000}`));
    }
    const index = buildInspectorLinksIndex(relationships);
    expect(index.size).toBe(count);

    const expectedOutbound = relationships.filter((r) => r.source === 'node:42');
    const expectedInbound = relationships.filter((r) => r.target === 'node:42');
    // Repeat lookups: the point of the index is that these are O(1) each.
    for (let probe = 0; probe < 1000; probe += 1) {
      const links = index.linksFor('node:42');
      expect(links.outbound.length).toBe(expectedOutbound.length);
      expect(links.inbound.length).toBe(expectedInbound.length);
    }
    expect(index.linksFor('node:42').outbound.map((r) => r.id))
      .toEqual(expectedOutbound.map((r) => r.id));
  });
});

describe('getInspectorLinksIndex (memoized by array reference)', () => {
  it('returns the identical index object for the same relationships array', () => {
    const relationships = [rel('a', 'b')];
    expect(getInspectorLinksIndex(relationships)).toBe(getInspectorLinksIndex(relationships));
  });

  it('rebuilds when the array reference changes, even with equal content', () => {
    const first = [rel('a', 'b')];
    const second = [...first];
    expect(getInspectorLinksIndex(first)).not.toBe(getInspectorLinksIndex(second));
    expect(getInspectorLinksIndex(second).linksFor('a').outbound).toEqual(first);
  });
});

describe('resolveInspectorLinks (index-backed replacement for the App.tsx scan)', () => {
  it('resolves entities outbound-first, then inbound', () => {
    const r1 = rel('a', 'b');
    const r2 = rel('c', 'a');
    const entityById = new Map([['a', entity('a')], ['b', entity('b')], ['c', entity('c')]]);
    const links = resolveInspectorLinks([r1, r2], entityById, 'a');

    expect(links).toEqual([
      { relationship: r1, entity: entity('b'), direction: 'outbound' },
      { relationship: r2, entity: entity('c'), direction: 'inbound' },
    ]);
  });

  it('returns an empty list for an undefined entity id', () => {
    expect(resolveInspectorLinks([rel('a', 'b')], byId('a'), undefined)).toEqual([]);
  });

  it('skips relationships whose other endpoint is missing from the entity map', () => {
    const r1 = rel('a', 'ghost');
    const r2 = rel('a', 'b');
    const entityById = new Map([['a', entity('a')], ['b', entity('b')]]);
    const links = resolveInspectorLinks([r1, r2], entityById, 'a');
    expect(links.map((link) => link.relationship.id)).toEqual([r2.id]);
    // The missing endpoint is still indexed — resolution is a separate concern.
    expect(links).toHaveLength(1);
  });

  it('surfaces a self-loop as both an outbound and an inbound link', () => {
    const loop = rel('a', 'a');
    const links = resolveInspectorLinks([loop], byId('a'), 'a');
    expect(links).toEqual([
      { relationship: loop, entity: entity('a'), direction: 'outbound' },
      { relationship: loop, entity: entity('a'), direction: 'inbound' },
    ]);
  });
});

describe('groupInspectorLinks (deterministic trust grouping for the Links tab)', () => {
  interface TestLink extends InspectorLinkLike {
    readonly label: string;
  }
  const link = (
    id: string,
    label: string,
    confidence: Confidence | undefined,
    type: Relationship['type'],
    direction: 'outbound' | 'inbound' = 'outbound',
  ): TestLink => ({
    relationship: rel('x', 'y', { id, type, confidence: confidence as Confidence }),
    direction,
    label,
  });
  const labelOf = (item: TestLink): string => item.label;

  it('returns no groups for an empty link list', () => {
    expect(groupInspectorLinks([], labelOf)).toEqual([]);
  });

  it('orders groups EXTRACTED → INFERRED → AMBIGUOUS, relations alphabetical inside a badge', () => {
    const groups = groupInspectorLinks([
      link('e1', 'alpha', undefined, 'contains'),
      link('e2', 'beta', 'confirmed', 'references'),
      link('e3', 'gamma', 'inferred', 'contains'),
      link('e4', 'delta', 'confirmed', 'contains'),
      link('e5', 'epsilon', 'inferred', 'activityOf'),
    ], labelOf);

    expect(groups.map((group) => [group.badge, group.relation])).toEqual([
      ['EXTRACTED', 'contains'],
      ['EXTRACTED', 'references'],
      ['INFERRED', 'activityOf'],
      ['INFERRED', 'contains'],
      ['AMBIGUOUS', 'contains'],
    ]);
  });

  it('sorts links inside a group by label, then direction (outbound first), then relationship id', () => {
    const groups = groupInspectorLinks([
      link('e9', 'zulu', 'confirmed', 'contains'),
      link('e7', 'mike', 'confirmed', 'contains', 'inbound'),
      link('e5', 'mike', 'confirmed', 'contains', 'outbound'),
      link('e3', 'alpha', 'confirmed', 'contains'),
    ], labelOf);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.links.map((item) => item.relationship.id)).toEqual(['e3', 'e5', 'e7', 'e9']);
  });

  it('is deterministic: shuffled input produces an identical grouping', () => {
    const links = [
      link('e1', 'alpha', 'confirmed', 'contains'),
      link('e2', 'beta', 'inferred', 'references'),
      link('e3', 'gamma', undefined, 'contains'),
      link('e4', 'delta', 'confirmed', 'related'),
      link('e5', 'epsilon', 'inferred', 'contains', 'inbound'),
    ];
    const shuffled = [links[3]!, links[0]!, links[4]!, links[1]!, links[2]!];
    expect(groupInspectorLinks(shuffled, labelOf)).toEqual(groupInspectorLinks(links, labelOf));
  });

  it('flags a missing confidence as AMBIGUOUS instead of guessing', () => {
    const groups = groupInspectorLinks([link('e1', 'alpha', undefined, 'related')], labelOf);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.badge).toBe('AMBIGUOUS');
  });
});
