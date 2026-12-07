import { describe, expect, it } from 'vitest';
import {
  materializeTier,
  RENDER_BUDGETS,
  resolveSemanticTier,
} from '../../src/renderer/graph/semantic-lod';

const makeNodes = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `n-${index}`,
  degree: index,
  timestamp: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
}));

const makeEdges = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `e-${index}`,
  source: `n-${index % 100}`,
  target: `n-${(index + 1) % 100}`,
}));

describe('semantic graph LOD', () => {
  it('caps overview objects and force-keeps selection', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: makeNodes(100),
      edges: makeEdges(200),
      selectedIds: new Set(['n-99']),
    });

    expect(result.nodeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.overview.nodes);
    expect(result.edgeIds.length).toBeLessThanOrEqual(RENDER_BUDGETS.overview.edges);
    expect(result.nodeIds.includes('n-99')).toBe(true);
  });

  it('ranks forced nodes before direct relationships, search relevance, recency, degree, and ID', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'degree', degree: 9, timestamp: '2026-01-01' },
        { id: 'recent', degree: 1, timestamp: '2026-01-05' },
        { id: 'search', degree: 0, timestamp: '2026-01-01' },
        { id: 'direct', degree: 0, timestamp: '2026-01-01' },
        { id: 'forced', degree: 0, timestamp: '2026-01-01' },
      ],
      edges: [],
      forcedVisibleIds: new Set(['forced']),
      relationshipDepthById: { direct: 1 },
      searchIds: new Set(['search']),
    });

    expect([...result.nodeIds]).toEqual(['forced', 'search', 'direct', 'recent', 'degree']);
  });

  it('force-keeps a search-only ID when direct relationships exhaust the overview budget', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: [
        { id: 'search-only', degree: 0, timestamp: '2026-01-01' },
        ...Array.from({ length: RENDER_BUDGETS.overview.nodes }, (_, index) => ({
          id: `direct-${index}`,
          degree: index,
          timestamp: '2026-01-02',
        })),
      ],
      edges: [],
      relationshipDepthById: Object.fromEntries(
        Array.from({ length: RENDER_BUDGETS.overview.nodes }, (_, index) => [`direct-${index}`, 1]),
      ),
      searchIds: new Set(['search-only']),
    });

    expect(result.nodeIds.includes('search-only')).toBe(true);
  });

  it('returns materialized IDs as runtime-immutable arrays', () => {
    const result = materializeTier({
      tier: 'overview',
      nodes: makeNodes(2),
      edges: makeEdges(1),
    });

    expect(Array.isArray(result.nodeIds)).toBe(true);
    const nodeIds = result.nodeIds as unknown as string[];
    expect(() => nodeIds.push('injected')).toThrow();
    expect(result.nodeIds).not.toContain('injected');
  });

  it('keeps the current tier inside the 0.04 scale hysteresis band', () => {
    expect(resolveSemanticTier(0.82, 'overview')).toBe('overview');
    expect(resolveSemanticTier(0.84, 'overview')).toBe('structural');
    expect(resolveSemanticTier(0.78, 'structural')).toBe('structural');
    expect(resolveSemanticTier(0.76, 'structural')).toBe('overview');
    expect(resolveSemanticTier(1.42, 'structural')).toBe('structural');
    expect(resolveSemanticTier(1.44, 'structural')).toBe('focus');
  });
});
