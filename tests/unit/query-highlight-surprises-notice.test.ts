import { describe, expect, it } from 'vitest';
import type { QueryRunResult } from '../../src/renderer/graph/query';
import { mapQueryOutcomeToHighlight } from '../../src/renderer/graph/query-highlight';
import type { Surprise, SurpriseStats } from '../../src/renderer/graph/surprises';

function makeSurprise(id: string, source: string, target: string, why: readonly string[]): Surprise {
  return Object.freeze({
    edge: Object.freeze({ id, source, target, type: 'references' }),
    score: 5,
    why,
  });
}

function makeStats(overrides?: Partial<SurpriseStats>): SurpriseStats {
  return {
    examined: 10,
    excludedStructural: 0,
    excludedDangling: 0,
    scored: 5,
    aboveThreshold: 3,
    returned: 3,
    ...overrides,
  };
}

function surprisesOutcome(surprises: readonly Surprise[], stats?: SurpriseStats): QueryRunResult {
  return {
    ok: true,
    kind: 'surprises',
    command: { kind: 'surprises', threshold: 4 },
    result: {
      surprises,
      stats: stats ?? makeStats({ aboveThreshold: surprises.length, returned: surprises.length }),
    },
  };
}

describe('mapQueryOutcomeToHighlight: surprises why preview', () => {
  it('keeps the bare stats notice when no surprises score', () => {
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome([], makeStats({ aboveThreshold: 0, returned: 0, scored: 0 })),
    );
    expect(mapping).toEqual({ status: 'notice', message: 'No surprises at threshold 4.' });
  });

  it('appends the single why line after the stats row for one surprise', () => {
    const mapping = mapQueryOutcomeToHighlight(surprisesOutcome(
      [makeSurprise('e-x', 'f-a', 'f-b', ['confidence INFERRED (+2)', 'cross-repository (+2): Repo One ↔ Repo Two'])],
      makeStats({ aboveThreshold: 1, returned: 1 }),
    ));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '1 surprise · threshold 4\n'
      + '· f-a → f-b: confidence INFERRED (+2)',
    );
  });

  it('caps the preview at the first three surprises, in result order', () => {
    const surprises = [1, 2, 3, 4, 5].map((n) => makeSurprise(`e-${n}`, `s-${n}`, `t-${n}`, [`reason ${n}`]));
    const mapping = mapQueryOutcomeToHighlight(
      surprisesOutcome(surprises, makeStats({ aboveThreshold: 5, returned: 5 })),
    );
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '5 surprises · threshold 4\n'
      + '· s-1 → t-1: reason 1\n'
      + '· s-2 → t-2: reason 2\n'
      + '· s-3 → t-3: reason 3',
    );
  });

  it('keeps the Top-N-of-M stats row as the first line when the result was truncated', () => {
    const mapping = mapQueryOutcomeToHighlight(surprisesOutcome(
      [makeSurprise('e-x', 'f-a', 'f-b', ['confidence AMBIGUOUS (+3)'])],
      makeStats({ aboveThreshold: 9, returned: 1 }),
    ));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice?.split('\n')[0]).toBe('Top 1 of 9 surprises · threshold 4');
  });

  it('truncates a long why line to 120 chars with an ellipsis', () => {
    const longWhy = `confidence AMBIGUOUS (+3) ${'x'.repeat(200)}`;
    const mapping = mapQueryOutcomeToHighlight(surprisesOutcome(
      [makeSurprise('e-x', 'f-a', 'f-b', [longWhy])],
      makeStats({ aboveThreshold: 1, returned: 1 }),
    ));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    const lines = mapping.notice!.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toHaveLength(120);
    expect(lines[1]!.endsWith('…')).toBe(true);
  });

  it('is deterministic across repeated mappings of the same outcome', () => {
    const outcome = surprisesOutcome([
      makeSurprise('e-x', 'f-a', 'f-b', ['confidence INFERRED (+2)']),
      makeSurprise('e-y', 'f-c', 'f-d', ['cross-domain (+1): D1 ↔ D2 within R']),
    ], makeStats({ aboveThreshold: 2, returned: 2 }));
    expect(mapQueryOutcomeToHighlight(outcome)).toEqual(mapQueryOutcomeToHighlight(outcome));
  });

  it('skips surprises without recorded reasons instead of emitting empty lines', () => {
    const mapping = mapQueryOutcomeToHighlight(surprisesOutcome([
      makeSurprise('e-0', 'f-z', 'f-y', []),
      makeSurprise('e-x', 'f-a', 'f-b', ['confidence INFERRED (+2)']),
    ], makeStats({ aboveThreshold: 2, returned: 2 })));
    expect(mapping.status).toBe('apply');
    if (mapping.status !== 'apply') return;
    expect(mapping.notice).toBe(
      '2 surprises · threshold 4\n'
      + '· f-a → f-b: confidence INFERRED (+2)',
    );
  });
});
