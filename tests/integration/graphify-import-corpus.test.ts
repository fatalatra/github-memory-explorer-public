import { describe, expect, it } from 'vitest';

import { convertGraphifyGraphDetailed } from '../../src/main/services/graphify-import';
import { readFileSync } from 'node:fs';
import { assertSafeSnapshot } from '../../src/shared/safety';

/**
 * Smoke test against the real Graphify corpus (1313 nodes / 3115 links).
 * Skipped unless GRAPHIFY_CORPUS_GRAPH points at a graph.json on disk.
 */
const corpusPath = process.env.GRAPHIFY_CORPUS_GRAPH;

describe.skipIf(corpusPath === undefined)('graphify corpus smoke (GRAPHIFY_CORPUS_GRAPH)', () => {
  it('converts the real corpus and passes the sanitizer gate', () => {
    const input: unknown = JSON.parse(readFileSync(corpusPath!, 'utf8'));
    const started = Date.now();
    const { snapshot, stats } = convertGraphifyGraphDetailed(input, {
      generatedAt: '2026-07-18T03:15:00.000Z',
      repositoryName: 'github-memory-explorer',
    });
    const elapsedMs = Date.now() - started;
    const accepted = assertSafeSnapshot(snapshot);

    expect(stats.nodes).toBeGreaterThan(1300);
    expect(stats.edges).toBeGreaterThan(3100);
    expect(stats.skipped.nodes).toBe(0);
    expect(stats.skipped.edges).toBe(0);
    expect(accepted.byteLength).toBeLessThan(32 * 1024 * 1024);
    console.log('corpus stats:', JSON.stringify({ ...stats, elapsedMs, bytes: accepted.byteLength }));
  }, 60_000);
});
