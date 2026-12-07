import { describe, expect, it } from 'vitest';
import type { Confidence, EntityType, Relationship } from '../../src/shared/contracts';
import {
  detectSurprisingConnections,
  PERIPHERAL_MAX_DEGREE,
  SURPRISE_DEFAULT_LIMIT,
  SURPRISE_DEFAULT_THRESHOLD,
  SURPRISE_WEIGHTS,
  type SurpriseEdgeInput,
  type SurpriseEntityInput,
} from '../../src/renderer/graph/surprises';
import { GOD_NODE_MIN_DEGREE } from '../../src/renderer/graph/semantic-lod';

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function entity(id: string, type: EntityType, extra?: Partial<SurpriseEntityInput>): SurpriseEntityInput {
  return { id, type, label: id, ...extra };
}

function edge(
  id: string,
  source: string,
  target: string,
  type: Relationship['type'] = 'related',
  confidence?: Confidence,
  relation?: string,
): SurpriseEdgeInput {
  return { id, source, target, type, confidence, relation };
}

/**
 * Skeleton: owner O → domains D1/D2 → repositories R1/R2, one module each.
 * Modules sit two contains-hops below their repository, so ancestor
 * resolution must walk the chain (no repositoryId/domainId fields here).
 */
function skeleton() {
  const entities: SurpriseEntityInput[] = [
    entity('O', 'owner'),
    entity('D1', 'domain'),
    entity('D2', 'domain'),
    entity('R1', 'repository'),
    entity('R2', 'repository'),
    entity('m1', 'module'),
    entity('m2', 'module'),
  ];
  const structure: SurpriseEdgeInput[] = [
    edge('c-o-d1', 'O', 'D1', 'contains', 'confirmed'),
    edge('c-o-d2', 'O', 'D2', 'contains', 'confirmed'),
    edge('c-d1-r1', 'D1', 'R1', 'contains', 'confirmed'),
    edge('c-d2-r2', 'D2', 'R2', 'contains', 'confirmed'),
    edge('c-r1-m1', 'R1', 'm1', 'contains', 'confirmed'),
    edge('c-r2-m2', 'R2', 'm2', 'contains', 'confirmed'),
  ];
  return { entities, structure };
}

function surpriseScores(result: ReturnType<typeof detectSurprisingConnections>): Map<string, number> {
  return new Map(result.surprises.map((surprise) => [surprise.edge.id, surprise.score]));
}

// ---------------------------------------------------------------------------
// Confidence heuristic
// ---------------------------------------------------------------------------

describe('surprises: confidence heuristic (edge-trust vocabulary)', () => {
  it('weights EXTRACTED +1 / INFERRED +2 / AMBIGUOUS +3 and explains each', () => {
    const { entities, structure } = skeleton();
    // Same repository, same domain — no other heuristic can fire.
    const edges: SurpriseEdgeInput[] = [
      ...structure,
      edge('e-confirmed', 'm1', 'm1b', 'related', 'confirmed'),
      edge('e-inferred', 'm1', 'm1b', 'references', 'inferred'),
      edge('e-ambiguous', 'm1', 'm1b', 'related', undefined),
    ];
    const all = [...entities, entity('m1b', 'module')];
    const result = detectSurprisingConnections(all, edges, { threshold: 1 });
    const scores = surpriseScores(result);

    expect(scores.get('e-confirmed')).toBe(SURPRISE_WEIGHTS.confidence.EXTRACTED);
    expect(scores.get('e-inferred')).toBe(SURPRISE_WEIGHTS.confidence.INFERRED);
    expect(scores.get('e-ambiguous')).toBe(SURPRISE_WEIGHTS.confidence.AMBIGUOUS);

    const whyOf = (id: string) => result.surprises.find((surprise) => surprise.edge.id === id)!.why;
    expect(whyOf('e-confirmed')).toEqual(['confidence EXTRACTED (+1)']);
    expect(whyOf('e-inferred')).toEqual(['confidence INFERRED (+2)']);
    expect(whyOf('e-ambiguous')).toEqual(['confidence AMBIGUOUS (+3)']);
  });
});

// ---------------------------------------------------------------------------
// Cross-repository / cross-domain heuristics
// ---------------------------------------------------------------------------

describe('surprises: cross-repository and cross-domain heuristics', () => {
  it('adds +2 for edges crossing repositories resolved via the contains hierarchy', () => {
    const { entities, structure } = skeleton();
    // m1 and m2 carry no repositoryId — the repo ancestor (R1 vs R2) must be
    // resolved by walking contains: m1 → R1, m2 → R2.
    const result = detectSurprisingConnections(
      entities,
      [...structure, edge('x-repo', 'm1', 'm2', 'references', 'inferred')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-repo')!;
    expect(surprise.score).toBe(SURPRISE_WEIGHTS.confidence.INFERRED + SURPRISE_WEIGHTS.crossRepository);
    expect(surprise.why).toContain('cross-repository (+2): R1 ↔ R2');
  });

  it('adds +1 for edges crossing domains within the same repository', () => {
    // Shared repository R1 is contained by both domains; m1 reaches D1, m2
    // reaches D2, but both resolve R1 as their (nearest) repository ancestor.
    const entities: SurpriseEntityInput[] = [
      entity('O', 'owner'),
      entity('D1', 'domain'),
      entity('D2', 'domain'),
      entity('R1', 'repository'),
      entity('m1', 'module'),
      entity('m2', 'module'),
    ];
    const result = detectSurprisingConnections(
      entities,
      [
        edge('c-o-d1', 'O', 'D1', 'contains', 'confirmed'),
        edge('c-o-d2', 'O', 'D2', 'contains', 'confirmed'),
        edge('c-d1-r1', 'D1', 'R1', 'contains', 'confirmed'),
        edge('c-d2-r1', 'D2', 'R1', 'contains', 'confirmed'),
        edge('c-d1-m1', 'D1', 'm1', 'contains', 'confirmed'),
        edge('c-d2-m2', 'D2', 'm2', 'contains', 'confirmed'),
        edge('c-r1-m1', 'R1', 'm1', 'contains', 'confirmed'),
        edge('c-r1-m2', 'R1', 'm2', 'contains', 'confirmed'),
        edge('x-domain', 'm1', 'm2', 'related', 'confirmed'),
      ],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-domain')!;
    expect(surprise.score).toBe(SURPRISE_WEIGHTS.confidence.EXTRACTED + SURPRISE_WEIGHTS.crossDomain);
    expect(surprise.why).toContain('cross-domain (+1): D1 ↔ D2 within R1');
  });

  it('prefers cross-repository over cross-domain when repositories differ', () => {
    const { entities, structure } = skeleton();
    const result = detectSurprisingConnections(
      entities,
      [...structure, edge('x-repo', 'm1', 'm2', 'related', 'confirmed')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-repo')!;
    expect(surprise.why.some((reason) => reason.startsWith('cross-domain'))).toBe(false);
  });

  it('falls back to repositoryId/domainId fields when the contains chain is unreachable', () => {
    const orphan = (id: string, repositoryId: string): SurpriseEntityInput => entity(id, 'module', { repositoryId });
    const entities: SurpriseEntityInput[] = [
      orphan('a', 'repo-x'),
      orphan('b', 'repo-y'),
      entity('repo-x', 'repository'),
      entity('repo-y', 'repository'),
    ];
    const result = detectSurprisingConnections(
      entities,
      [edge('x-orphan', 'a', 'b', 'references', 'inferred')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-orphan')!;
    expect(surprise.score).toBe(SURPRISE_WEIGHTS.confidence.INFERRED + SURPRISE_WEIGHTS.crossRepository);
    expect(surprise.why).toContain('cross-repository (+2): repo-x ↔ repo-y');
  });
});

// ---------------------------------------------------------------------------
// Peripheral → hub heuristic
// ---------------------------------------------------------------------------

describe('surprises: peripheral→hub heuristic', () => {
  function hubWorld() {
    const { entities, structure } = skeleton();
    const leaves: SurpriseEntityInput[] = [];
    const hubEdges: SurpriseEdgeInput[] = [...structure];
    // R1 accumulates god-degree through containment mass (mechanical-hub
    // filter does not apply to repositories).
    for (let index = 0; index < GOD_NODE_MIN_DEGREE + 1; index += 1) {
      const leafId = `f${index}`;
      leaves.push(entity(leafId, 'file'));
      hubEdges.push(edge(`c-r1-${leafId}`, 'R1', leafId, 'contains', 'confirmed'));
    }
    return { entities: [...entities, ...leaves], hubEdges };
  }

  it('adds +1 when a peripheral node (degree ≤ 2) links to a god-node hub', () => {
    const { entities, hubEdges } = hubWorld();
    const result = detectSurprisingConnections(
      entities,
      [...hubEdges, edge('x-hub', 'f3', 'R1', 'references', 'inferred')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-hub')!;
    expect(surprise.score).toBe(
      SURPRISE_WEIGHTS.confidence.INFERRED + SURPRISE_WEIGHTS.peripheralToHub,
    );
    const reason = surprise.why.find((entry) => entry.startsWith('peripheral→hub'))!;
    // f3's degree counts its containment edge plus the surprising edge itself.
    expect(reason).toContain('f3 (degree 2)');
    expect(reason).toContain('god node R1');
  });

  it('does not fire when the peripheral end exceeds the peripheral degree cap', () => {
    const { entities, hubEdges } = hubWorld();
    // Give m1 extra references so its degree exceeds PERIPHERAL_MAX_DEGREE.
    const busy: SurpriseEdgeInput[] = [];
    for (let index = 0; index <= PERIPHERAL_MAX_DEGREE; index += 1) {
      busy.push(edge(`busy-${index}`, 'm1', `f${index}`, 'references', 'confirmed'));
    }
    const result = detectSurprisingConnections(
      entities,
      [...hubEdges, ...busy, edge('x-hub', 'm1', 'R1', 'references', 'inferred')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-hub')!;
    expect(surprise.why.some((reason) => reason.startsWith('peripheral→hub'))).toBe(false);
  });

  it('does not fire for mechanical hubs (files) even at god degree', () => {
    const { entities, structure } = skeleton();
    const edges: SurpriseEdgeInput[] = [...structure];
    const extra: SurpriseEntityInput[] = [entity('big-file', 'file'), entity('tiny', 'module')];
    for (let index = 0; index < GOD_NODE_MIN_DEGREE + 1; index += 1) {
      const leafId = `fb${index}`;
      extra.push(entity(leafId, 'file'));
      edges.push(edge(`c-bf-${leafId}`, 'big-file', leafId, 'contains', 'confirmed'));
    }
    const result = detectSurprisingConnections(
      [...entities, ...extra],
      [...edges, edge('x-bf', 'tiny', 'big-file', 'references', 'inferred')],
      { threshold: 1 },
    );

    const surprise = result.surprises.find((entry) => entry.edge.id === 'x-bf')!;
    expect(surprise.why.some((reason) => reason.startsWith('peripheral→hub'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Structural noise suppression
// ---------------------------------------------------------------------------

describe('surprises: structural noise suppression', () => {
  it('never scores contains/activityOf/self-loop edges, however ambiguous', () => {
    const { entities, structure } = skeleton();
    const noisy: SurpriseEdgeInput[] = [
      ...structure.map((entry) => ({ ...entry, confidence: undefined })),
      edge('a-1', 'm1', 'R1', 'activityOf', undefined),
      edge('self-1', 'm1', 'm1', 'related', undefined),
    ];
    const result = detectSurprisingConnections(entities, noisy, { threshold: 1 });

    expect(result.surprises).toEqual([]);
    expect(result.stats.excludedStructural).toBe(noisy.length);
    expect(result.stats.scored).toBe(0);
  });

  it('excludes dangling edges (endpoint missing from the entity set)', () => {
    const { entities, structure } = skeleton();
    const result = detectSurprisingConnections(
      entities,
      [...structure, edge('dangling', 'm1', 'ghost', 'references', undefined)],
      { threshold: 1 },
    );

    expect(result.surprises).toEqual([]);
    expect(result.stats.excludedDangling).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Composite scoring, threshold, limit, determinism
// ---------------------------------------------------------------------------

describe('surprises: composite scoring and ranking', () => {
  it('stacks heuristics: ambiguous + cross-repo + peripheral→hub clears the default threshold', () => {
    const { entities, structure } = skeleton();
    const leaves: SurpriseEntityInput[] = [];
    const edges: SurpriseEdgeInput[] = [...structure];
    for (let index = 0; index < GOD_NODE_MIN_DEGREE; index += 1) {
      const leafId = `f${index}`;
      leaves.push(entity(leafId, 'file'));
      edges.push(edge(`c-r1-${leafId}`, 'R1', leafId, 'contains', 'confirmed'));
    }
    // m2: peripheral (degree 1 via containment) → R1: god hub; cross-repo; AMBIGUOUS.
    edges.push(edge('x-composite', 'm2', 'R1', 'references', undefined, 'semantically_similar_to'));

    const result = detectSurprisingConnections([...entities, ...leaves], edges);
    expect(result.surprises).toHaveLength(1);
    const surprise = result.surprises[0]!;
    expect(surprise.score).toBe(
      SURPRISE_WEIGHTS.confidence.AMBIGUOUS
      + SURPRISE_WEIGHTS.crossRepository
      + SURPRISE_WEIGHTS.peripheralToHub,
    );
    expect(surprise.edge.relation).toBe('semantically_similar_to');
    expect(surprise.why).toEqual([
      'confidence AMBIGUOUS (+3)',
      'cross-repository (+2): R2 ↔ R1',
      expect.stringContaining('peripheral→hub (+1):'),
    ]);
  });

  it('applies the default threshold of 4 and honours a custom threshold', () => {
    const { entities, structure } = skeleton();
    const edges: SurpriseEdgeInput[] = [
      ...structure,
      edge('score-3', 'm1', 'R1', 'references', undefined), // AMBIGUOUS only
      edge('score-4', 'm1', 'm2', 'references', 'inferred'), // INFERRED + cross-repo
    ];
    const atDefault = detectSurprisingConnections(entities, edges);
    expect(surpriseScores(atDefault).has('score-3')).toBe(false);
    expect(surpriseScores(atDefault).get('score-4')).toBe(4);
    expect(atDefault.stats.aboveThreshold).toBe(1);

    const lowered = detectSurprisingConnections(entities, edges, { threshold: 3 });
    expect(surpriseScores(lowered).has('score-3')).toBe(true);
    expect(lowered.stats.aboveThreshold).toBe(2);
    expect(SURPRISE_DEFAULT_THRESHOLD).toBe(4);
  });

  it('caps the result at the limit (default 20) and keeps the highest scores', () => {
    const { entities, structure } = skeleton();
    const extras: SurpriseEntityInput[] = [];
    const edges: SurpriseEdgeInput[] = [...structure];
    // 25 cross-repo edges: 5 ambiguous (score 5) and 20 inferred (score 4).
    for (let index = 0; index < 25; index += 1) {
      const peerId = `p${index}`;
      extras.push(entity(peerId, 'module'));
      edges.push(edge(`c-r2-${peerId}`, 'R2', peerId, 'contains', 'confirmed'));
      edges.push(edge(
        `x-${String(index).padStart(2, '0')}`,
        'm1',
        peerId,
        'references',
        index < 5 ? undefined : 'inferred',
      ));
    }
    const result = detectSurprisingConnections([...entities, ...extras], edges);

    expect(result.surprises).toHaveLength(SURPRISE_DEFAULT_LIMIT);
    expect(result.stats.aboveThreshold).toBe(25);
    expect(result.stats.returned).toBe(SURPRISE_DEFAULT_LIMIT);
    const scores = result.surprises.map((surprise) => surprise.score);
    expect(scores.slice(0, 5)).toEqual([5, 5, 5, 5, 5]);
    expect(Math.min(...scores)).toBe(4);

    const limited = detectSurprisingConnections([...entities, ...extras], edges, { limit: 3 });
    expect(limited.surprises.map((surprise) => surprise.score)).toEqual([5, 5, 5]);
  });

  it('breaks score ties by edge id, deterministically under shuffled input', () => {
    const { entities, structure } = skeleton();
    const extras: SurpriseEntityInput[] = [];
    const edges: SurpriseEdgeInput[] = [...structure];
    for (let index = 0; index < 6; index += 1) {
      const peerId = `p${index}`;
      extras.push(entity(peerId, 'module'));
      edges.push(edge(`c-r2-${peerId}`, 'R2', peerId, 'contains', 'confirmed'));
      edges.push(edge(`x-${index}`, 'm1', peerId, 'references', 'inferred'));
    }
    const all = [...entities, ...extras];

    const baseline = detectSurprisingConnections(all, edges);
    const ids = baseline.surprises.map((surprise) => surprise.edge.id);
    expect(ids).toEqual([...ids].sort());

    const shuffledEdges = [...edges].reverse();
    const shuffledEntities = [...all].reverse();
    const rerun = detectSurprisingConnections(shuffledEntities, shuffledEdges);
    expect(rerun).toEqual(baseline);
  });

  it('validates options like the other graph/query modules', () => {
    const { entities, structure } = skeleton();
    expect(() => detectSurprisingConnections(entities, structure, { threshold: Number.NaN }))
      .toThrow(TypeError);
    expect(() => detectSurprisingConnections(entities, structure, { limit: 0 }))
      .toThrow(TypeError);
    expect(() => detectSurprisingConnections(entities, structure, { limit: 2.5 }))
      .toThrow(TypeError);
  });

  it('freezes the result, every surprise, and the stats', () => {
    const { entities, structure } = skeleton();
    const result = detectSurprisingConnections(
      entities,
      [...structure, edge('x-repo', 'm1', 'm2', 'references', 'inferred')],
    );

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.surprises)).toBe(true);
    expect(Object.isFrozen(result.stats)).toBe(true);
    expect(Object.isFrozen(result.surprises[0])).toBe(true);
    expect(Object.isFrozen(result.surprises[0]!.edge)).toBe(true);
    expect(Object.isFrozen(result.surprises[0]!.why)).toBe(true);
  });

  it('reports honest stats for an empty graph', () => {
    const result = detectSurprisingConnections([], []);
    expect(result.surprises).toEqual([]);
    expect(result.stats).toEqual({
      examined: 0,
      excludedStructural: 0,
      excludedDangling: 0,
      scored: 0,
      aboveThreshold: 0,
      returned: 0,
    });
  });
});
