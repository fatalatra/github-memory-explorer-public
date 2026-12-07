import { performance } from 'node:perf_hooks';
import {
  buildSearchIndex,
  type SearchResult,
} from '../../src/renderer/app/search-index';
import type { Entity } from '../../src/shared/contracts';
import { describe, expect, it } from 'vitest';

function entity(
  id: string,
  type: Entity['type'],
  label: string,
  overrides: Partial<Entity> = {},
): Entity {
  return {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: 'source:00000000000000000000',
    ...overrides,
  };
}

function ids(results: readonly SearchResult[]): string[] {
  return results.map((result) => result.entity.id);
}

describe('local search fields and aliases', () => {
  const entities = [
    entity('domain:a', 'domain', 'Products'),
    entity('repository:a', 'repository', 'Memory Explorer', { domainId: 'domain:a' }),
    entity('commit:a', 'commit', 'Build deterministic index', {
      domainId: 'domain:a',
      repositoryId: 'repository:a',
      sha: 'abcdef1234567890',
    }),
    entity('file:a', 'file', 'SearchIndex', {
      domainId: 'domain:a',
      repositoryId: 'repository:a',
      path: 'src/renderer/SearchIndex.ts',
    }),
    entity('pullRequest:a', 'pullRequest', 'Ship command palette', {
      domainId: 'domain:a',
      repositoryId: 'repository:a',
      number: 42,
    }),
  ];

  it('indexes normalized label, path, SHA, number, repository label, and type', () => {
    const index = buildSearchIndex(entities);

    expect(ids(index.search('ｓｅａｒｃｈｉｎｄｅｘ'))).toContain('file:a');
    expect(ids(index.search('renderer/searchindex'))).toContain('file:a');
    expect(ids(index.search('abcdef12'))).toContain('commit:a');
    expect(ids(index.search('#42'))).toContain('pullRequest:a');
    expect(ids(index.search('memory explorer'))).toContain('commit:a');
    expect(ids(index.search('commit'))).toContain('commit:a');
  });

  it('supports human type aliases for repositories and pull requests', () => {
    const index = buildSearchIndex(entities);

    expect(ids(index.search('repo'))).toContain('repository:a');
    expect(ids(index.search('pr'))).toContain('pullRequest:a');
    expect(ids(index.search('pull request'))).toContain('pullRequest:a');
  });

  it('snapshots and deep-freezes indexed entity data and evidence references', () => {
    const mutable = entity('activityBucket:a', 'activityBucket', 'Stable history bucket', {
      evidenceRefs: ['commit:evidence'],
    });
    const index = buildSearchIndex([mutable]);

    mutable.label = 'Caller-mutated label';
    mutable.evidenceRefs?.push('commit:caller-mutation');
    const result = index.search('stable history bucket')[0];

    expect(result?.entity.label).toBe('Stable history bucket');
    expect(result?.entity.evidenceRefs).toEqual(['commit:evidence']);
    expect(Object.isFrozen(result?.entity)).toBe(true);
    expect(Object.isFrozen(result?.entity.evidenceRefs)).toBe(true);
    expect(index.search('caller mutated label')).toEqual([]);
  });
});

describe('deterministic ranking', () => {
  const rankedEntities = [
    entity('file:subsequence', 'file', 'A long path hides answers'),
    entity('file:substring', 'file', 'Scalphabet notes'),
    entity('file:token-prefix', 'file', 'The Alphawave guide'),
    entity('file:prefix', 'file', 'Alphabet handbook'),
    entity('file:exact', 'file', 'Alpha'),
  ];

  it('orders exact label, prefix, token prefix, substring, then compact subsequence', () => {
    const results = buildSearchIndex(rankedEntities).search('alpha');

    expect(ids(results)).toEqual([
      'file:exact',
      'file:prefix',
      'file:token-prefix',
      'file:substring',
      'file:subsequence',
    ]);
    expect(results.map((result) => result.matchKind)).toEqual([
      'exact-label',
      'prefix',
      'token-prefix',
      'substring',
      'subsequence',
    ]);
  });

  it('uses stable tie breakers independent of input order', () => {
    const forward = buildSearchIndex(rankedEntities).search('file');
    const reverse = buildSearchIndex([...rankedEntities].reverse()).search('file');

    expect(ids(reverse)).toEqual(ids(forward));
  });
});

describe('search scope reporting', () => {
  const scopedEntities = [
    entity('domain:a', 'domain', 'Alpha Domain'),
    entity('domain:b', 'domain', 'Beta Domain'),
    entity('repository:a', 'repository', 'Alpha Repo', { domainId: 'domain:a' }),
    entity('repository:b', 'repository', 'Beta Repo', { domainId: 'domain:b' }),
    entity('commit:a', 'commit', 'Sync memory', {
      domainId: 'domain:a',
      repositoryId: 'repository:a',
      timestamp: '2026-07-01T00:00:00Z',
    }),
    entity('commit:b', 'commit', 'Sync memory', {
      domainId: 'domain:b',
      repositoryId: 'repository:b',
      timestamp: '2026-06-01T00:00:00Z',
    }),
  ];

  it('reports results outside filters instead of removing or mutating them', () => {
    const scope = {
      domains: ['domain:a'],
      repositories: ['repository:a'],
      types: ['commit'] as const,
      from: '2026-07-01T00:00:00Z',
    };
    const before = structuredClone(scope);
    const results = buildSearchIndex(scopedEntities).search('sync memory', scope);

    expect(ids(results)).toEqual(['commit:a', 'commit:b']);
    expect(results.find((result) => result.entity.id === 'commit:a')?.outsideActiveFilters).toBe(false);
    expect(results.find((result) => result.entity.id === 'commit:b')?.outsideActiveFilters).toBe(true);
    expect(results.find((result) => result.entity.id === 'commit:a')?.scopeLabel).toBe('Commit · Alpha Repo');
    expect(scope).toEqual(before);
  });
});

describe('10,000 entity performance target', () => {
  it('keeps warm local-search p95 at or below 100 ms', () => {
    const entities = Array.from({ length: 10_000 }, (_, index) => entity(
      `file:${index.toString().padStart(5, '0')}`,
      'file',
      `Memory Node ${index}`,
      { path: `src/modules/node-${index}.ts` },
    ));
    const index = buildSearchIndex(entities);

    index.search('node-9999');
    index.search('node-9999');
    const samples = Array.from({ length: 20 }, () => {
      const started = performance.now();
      const results = index.search('node-9999');
      const elapsed = performance.now() - started;
      expect(ids(results)).toContain('file:09999');
      return elapsed;
    }).sort((left, right) => left - right);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;

    expect(p95).toBeLessThanOrEqual(100);
  });
});
