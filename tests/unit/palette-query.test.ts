import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import {
  buildPaletteQueryPreview,
  detectQueryKeyword,
  rewriteQueryWithCandidate,
  summarizeQueryCommand,
} from '../../src/renderer/app/palette-query';

type RelationshipType = Relationship['type'];

function makeGraph(): MemoryGraph {
  return new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
    type: 'directed',
    multi: true,
    allowSelfLoops: false,
  });
}

function addNode(graph: MemoryGraph, id: string, label: string, type: EntityType = 'file'): void {
  graph.addNode(id, {
    id,
    type,
    label,
    confidence: 'confirmed',
    sourceRef: 'test',
    x: 0,
    y: 0,
    size: 1,
    color: '#ffffff',
  });
}

function addEdge(
  graph: MemoryGraph,
  id: string,
  source: string,
  target: string,
  type: RelationshipType = 'references',
): void {
  graph.addDirectedEdgeWithKey(id, source, target, {
    id,
    source,
    target,
    type,
    confidence: 'confirmed',
    sourceRef: 'test',
    size: 0.3,
    color: '#ffffff',
  });
}

function seedGraph(): MemoryGraph {
  const graph = makeGraph();
  addNode(graph, 'repo:alpha', 'Alpha', 'repository');
  addNode(graph, 'repo:alpine', 'Alpine', 'repository');
  addNode(graph, 'file:beta', 'Beta');
  addEdge(graph, 'e-1', 'repo:alpha', 'file:beta');
  addEdge(graph, 'e-2', 'repo:alpine', 'file:beta');
  return graph;
}

describe('detectQueryKeyword', () => {
  it('detects the three query prefixes case-insensitively', () => {
    expect(detectQueryKeyword('path a -> b')).toBe('path');
    expect(detectQueryKeyword('Path a -> b')).toBe('path');
    expect(detectQueryKeyword('PATH a -> b')).toBe('path');
    expect(detectQueryKeyword('affected Alpha')).toBe('affected');
    expect(detectQueryKeyword('AFFECTED Alpha 3')).toBe('affected');
    expect(detectQueryKeyword('neighbors Alpha')).toBe('neighbors');
    expect(detectQueryKeyword('Neighbors Alpha 2')).toBe('neighbors');
  });

  it('treats a bare keyword as query mode so the syntax hint shows', () => {
    expect(detectQueryKeyword('path')).toBe('path');
    expect(detectQueryKeyword('affected')).toBe('affected');
    expect(detectQueryKeyword('neighbors')).toBe('neighbors');
  });

  it('ignores ordinary search text and lookalike prefixes', () => {
    expect(detectQueryKeyword('pathway to victory')).toBeNull();
    expect(detectQueryKeyword('affectedness')).toBeNull();
    expect(detectQueryKeyword('neighbor Alpha')).toBeNull();
    expect(detectQueryKeyword('alpha path beta')).toBeNull();
    expect(detectQueryKeyword('')).toBeNull();
    expect(detectQueryKeyword('repo:alpha')).toBeNull();
  });
});

describe('buildPaletteQueryPreview', () => {
  it('returns undefined outside query mode', () => {
    expect(buildPaletteQueryPreview(seedGraph(), 'Alpha')).toBeUndefined();
  });

  it('summarizes a ready path query', () => {
    const preview = buildPaletteQueryPreview(seedGraph(), 'path Alpha -> Beta');
    expect(preview).toEqual({ status: 'ready', summary: 'Shortest path, up to 8 hops' });
  });

  it('summarizes explicit depth arguments', () => {
    expect(buildPaletteQueryPreview(seedGraph(), 'affected Beta 3')).toEqual({
      status: 'ready',
      summary: 'Dependents up to depth 3',
    });
    expect(buildPaletteQueryPreview(seedGraph(), 'neighbors Alpha 2')).toEqual({
      status: 'ready',
      summary: 'Neighborhood depth 2',
    });
    expect(buildPaletteQueryPreview(seedGraph(), 'neighbors Alpha all')).toEqual({
      status: 'ready',
      summary: 'Neighborhood depth all',
    });
  });

  it('exposes ambiguous candidates with their operand', () => {
    const preview = buildPaletteQueryPreview(seedGraph(), 'affected Al');
    expect(preview?.status).toBe('candidates');
    if (preview?.status !== 'candidates') return;
    expect(preview.operand).toBe('target');
    expect(preview.candidates.map((candidate) => candidate.id)).toEqual(['repo:alpha', 'repo:alpine']);
    expect(preview.candidates[0]).toMatchObject({ label: 'Alpha', type: 'repository' });
  });

  it('reports not-found and syntax failures as hint text', () => {
    const notFound = buildPaletteQueryPreview(seedGraph(), 'neighbors Zzz');
    expect(notFound).toEqual({ status: 'error', message: 'No entity matches "Zzz".' });
    const syntax = buildPaletteQueryPreview(seedGraph(), 'path Alpha');
    expect(syntax?.status).toBe('error');
    if (syntax?.status === 'error') expect(syntax.message).toContain('path expects');
  });
});

describe('summarizeQueryCommand', () => {
  it('formats every command kind', () => {
    expect(summarizeQueryCommand({ kind: 'path', sourceId: 'a', targetId: 'b', maxHops: 4 }))
      .toBe('Shortest path, up to 4 hops');
    expect(summarizeQueryCommand({ kind: 'affected', targetId: 'a', depth: 2 }))
      .toBe('Dependents up to depth 2');
    expect(summarizeQueryCommand({ kind: 'neighbors', targetId: 'a', depth: 1 }))
      .toBe('Neighborhood depth 1');
  });
});

describe('rewriteQueryWithCandidate', () => {
  const candidate = Object.freeze({ id: 'repo:alpha', label: 'Alpha', type: 'repository' as const });

  it('rewrites the affected/neighbors operand with the exact id', () => {
    expect(rewriteQueryWithCandidate('affected Al', 'target', candidate)).toBe('affected repo:alpha');
    expect(rewriteQueryWithCandidate('neighbors Al', 'target', candidate)).toBe('neighbors repo:alpha');
  });

  it('preserves a trailing depth modifier after the exact id', () => {
    expect(rewriteQueryWithCandidate('affected Al 3', 'target', candidate)).toBe('affected repo:alpha 3');
    expect(rewriteQueryWithCandidate('neighbors Al all', 'target', candidate)).toBe('neighbors repo:alpha all');
  });

  it('rewrites only the ambiguous path operand', () => {
    expect(rewriteQueryWithCandidate('path Al -> Beta', 'source', candidate)).toBe('path repo:alpha -> Beta');
    expect(rewriteQueryWithCandidate('path Beta -> Al', 'target', candidate)).toBe('path Beta -> repo:alpha');
    expect(rewriteQueryWithCandidate('path Beta -> Al 5', 'target', candidate)).toBe('path Beta -> repo:alpha 5');
  });

  it('produces input that resolves to an executable query', () => {
    const graph = seedGraph();
    const rewritten = rewriteQueryWithCandidate('affected Al', 'target', candidate);
    const preview = buildPaletteQueryPreview(graph, rewritten);
    expect(preview).toEqual({ status: 'ready', summary: 'Dependents up to depth 2' });
  });
});
