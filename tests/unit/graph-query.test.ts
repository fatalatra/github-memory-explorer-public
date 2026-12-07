import Graph from 'graphology';
import { describe, expect, it } from 'vitest';
import type { EntityType, Relationship } from '../../src/shared/contracts';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import {
  affected,
  parseQuery,
  resolveEntityName,
  runQuery,
  shortestPath,
} from '../../src/renderer/graph/query';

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

function nodeIds(result: { nodes: readonly { id: string }[] }): string[] {
  return result.nodes.map((node) => node.id);
}

function edgeIds(result: { edges: readonly { id: string }[] }): string[] {
  return result.edges.map((edge) => edge.id);
}

describe('shortestPath', () => {
  it('finds a direct path and returns an explicit single-edge set', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addEdge(graph, 'e-ab', 'a', 'b');

    const result = shortestPath(graph, 'a', 'b');

    expect(result).not.toBeNull();
    expect(nodeIds(result!)).toEqual(['a', 'b']);
    expect(edgeIds(result!)).toEqual(['e-ab']);
    expect(result!.nodes.map((node) => node.depth)).toEqual([0, 1]);
    expect(result!.edges[0]).toMatchObject({ source: 'a', target: 'b', type: 'references' });
  });

  it('finds a detour when no direct edge exists', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addEdge(graph, 'e-ac', 'a', 'c');
    addEdge(graph, 'e-cb', 'c', 'b');

    const result = shortestPath(graph, 'a', 'b');

    expect(nodeIds(result!)).toEqual(['a', 'c', 'b']);
    expect(edgeIds(result!)).toEqual(['e-ac', 'e-cb']);
  });

  it('respects maxHops and returns null beyond the hop budget', () => {
    const graph = makeGraph();
    for (const id of ['a', 'b', 'c', 'd']) addNode(graph, id, id);
    addEdge(graph, 'e-ab', 'a', 'b');
    addEdge(graph, 'e-bc', 'b', 'c');
    addEdge(graph, 'e-cd', 'c', 'd');

    expect(shortestPath(graph, 'a', 'd', { maxHops: 2 })).toBeNull();
    expect(nodeIds(shortestPath(graph, 'a', 'd', { maxHops: 3 })!)).toEqual(['a', 'b', 'c', 'd']);
    // default maxHops is 8, so the same path resolves without options
    expect(nodeIds(shortestPath(graph, 'a', 'd')!)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('returns null when no path exists', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');

    expect(shortestPath(graph, 'a', 'b')).toBeNull();
  });

  it('walks the undirected projection by default and honors outbound direction', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addEdge(graph, 'e-ca', 'c', 'a');
    addEdge(graph, 'e-cb', 'c', 'b');

    // Undirected: a <- c -> b connects a to b through c.
    expect(nodeIds(shortestPath(graph, 'a', 'b')!)).toEqual(['a', 'c', 'b']);
    // Directed outbound from a: no route.
    expect(shortestPath(graph, 'a', 'b', { direction: 'outbound' })).toBeNull();
    // Directed outbound from c reaches both.
    expect(nodeIds(shortestPath(graph, 'c', 'b', { direction: 'outbound' })!)).toEqual(['c', 'b']);
  });

  it('is deterministic across equal-length paths and parallel edges', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'x', 'Xray');
    addNode(graph, 'y', 'Yankee');
    // Two equal paths a->x->b and a->y->b: x < y must always win.
    addEdge(graph, 'e-ax', 'a', 'x');
    addEdge(graph, 'e-xb', 'x', 'b');
    addEdge(graph, 'e-ay', 'a', 'y');
    addEdge(graph, 'e-yb', 'y', 'b');
    // Parallel edges a->x: lower edge id must win.
    addEdge(graph, 'e-ax-2', 'a', 'x');

    const first = shortestPath(graph, 'a', 'b');
    const second = shortestPath(graph, 'a', 'b');

    expect(nodeIds(first!)).toEqual(['a', 'x', 'b']);
    expect(edgeIds(first!)).toEqual(['e-ax', 'e-xb']);
    expect(first).toEqual(second);
  });

  it('returns only the path edges, never the induced subgraph', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addEdge(graph, 'e-ac', 'a', 'c');
    addEdge(graph, 'e-cb', 'c', 'b');
    // Extra edge between path nodes that is not on the chosen shortest path…
    addEdge(graph, 'e-ab-long', 'a', 'b', 'related');

    const direct = shortestPath(graph, 'a', 'b');
    // Direct edge wins (1 hop < 2 hops) and the detour edges stay out.
    expect(edgeIds(direct!)).toEqual(['e-ab-long']);

    const detour = shortestPath(graph, 'a', 'c');
    expect(edgeIds(detour!)).toEqual(['e-ac']);
  });

  it('handles source === target as a trivial single-node path', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');

    const result = shortestPath(graph, 'a', 'a');

    expect(nodeIds(result!)).toEqual(['a']);
    expect(result!.edges).toEqual([]);
  });

  it('rejects unknown nodes and invalid options', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');

    expect(() => shortestPath(graph, 'a', 'zzz')).toThrow(/unknown node/u);
    expect(() => shortestPath(graph, 'zzz', 'a')).toThrow(/unknown node/u);
    expect(() => shortestPath(graph, 'a', 'a', { maxHops: 0 })).toThrow(/positive integer/u);
    expect(() => shortestPath(graph, 'a', 'a', { maxHops: 1.5 })).toThrow(/positive integer/u);
  });
});

describe('affected', () => {
  function chainGraph(): MemoryGraph {
    // d -> c -> b -> a: d depends on c, c on b, b on a.
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addNode(graph, 'd', 'Delta');
    addEdge(graph, 'e-ba', 'b', 'a');
    addEdge(graph, 'e-cb', 'c', 'b');
    addEdge(graph, 'e-dc', 'd', 'c');
    return graph;
  }

  it('reverse-traverses inbound edges with depths, defaulting to depth 2', () => {
    const graph = chainGraph();

    const result = affected(graph, 'a');

    expect(nodeIds(result)).toEqual(['a', 'b', 'c']);
    expect(result.nodes.map((node) => node.depth)).toEqual([0, 1, 2]);
    expect(edgeIds(result)).toEqual(['e-ba', 'e-cb']);
  });

  it('honors an explicit depth', () => {
    const graph = chainGraph();

    expect(nodeIds(affected(graph, 'a', { depth: 1 }))).toEqual(['a', 'b']);
    expect(nodeIds(affected(graph, 'a', { depth: 3 }))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ignores outbound edges (dependents of the target, not its dependencies)', () => {
    const graph = chainGraph();
    // a -> q means a depends on q; q must NOT appear in affected(a).
    addNode(graph, 'q', 'Quebec');
    addEdge(graph, 'e-aq', 'a', 'q');

    const result = affected(graph, 'a');

    expect(result.nodes.some((node) => node.id === 'q')).toBe(false);
    expect(result.edges.some((edge) => edge.id === 'e-aq')).toBe(false);
  });

  it('filters by relationship types', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addEdge(graph, 'e-ba', 'b', 'a', 'references');
    addEdge(graph, 'e-ca', 'c', 'a', 'contains');

    const referencesOnly = affected(graph, 'a', { relations: ['references'] });
    expect(nodeIds(referencesOnly)).toEqual(['a', 'b']);
    expect(edgeIds(referencesOnly)).toEqual(['e-ba']);

    const everything = affected(graph, 'a');
    expect(nodeIds(everything)).toEqual(['a', 'b', 'c']);

    expect(() => affected(graph, 'a', { relations: [] })).toThrow(/non-empty/u);
    expect(() => affected(graph, 'a', { relations: ['nope' as RelationshipType] })).toThrow(/unknown relationship/u);
  });

  it('suppresses super-hub transit by default and restores it on demand', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'hub', 'Superhub');
    // hub -> a: hub is a depth-1 dependent of a.
    addEdge(graph, 'e-hub-a', 'hub', 'a');
    // p1..p3 -> hub: dependents of the hub; hub degree = 4 >= threshold 3.
    for (const id of ['p1', 'p2', 'p3']) {
      addNode(graph, id, id);
      addEdge(graph, `e-${id}-hub`, id, 'hub');
    }

    const suppressed = affected(graph, 'a', { depth: 3, hubDegreeThreshold: 3 });
    // hub appears as a leaf, but p1..p3 never get reached through it.
    expect(nodeIds(suppressed)).toEqual(['a', 'hub']);
    expect(edgeIds(suppressed)).toEqual(['e-hub-a']);

    const flooded = affected(graph, 'a', { depth: 3, hubDegreeThreshold: 3, suppressHubTransit: false });
    expect(nodeIds(flooded)).toEqual(['a', 'hub', 'p1', 'p2', 'p3']);
    expect(edgeIds(flooded)).toEqual(['e-hub-a', 'e-p1-hub', 'e-p2-hub', 'e-p3-hub']);
  });

  it('records every filtered inbound edge of expanded nodes, not just tree edges', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');
    addNode(graph, 'b', 'Beta');
    addNode(graph, 'c', 'Gamma');
    addEdge(graph, 'e-ba', 'b', 'a');
    addEdge(graph, 'e-ca', 'c', 'a');
    // c -> b: an extra dependency edge inside the affected cone.
    addEdge(graph, 'e-cb', 'c', 'b');

    const result = affected(graph, 'a', { depth: 2 });

    expect(nodeIds(result)).toEqual(['a', 'b', 'c']);
    expect(edgeIds(result)).toEqual(['e-ba', 'e-ca', 'e-cb']);
  });

  it('rejects unknown targets and invalid depths', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'Alpha');

    expect(() => affected(graph, 'zzz')).toThrow(/unknown node/u);
    expect(() => affected(graph, 'a', { depth: 0 })).toThrow(/positive integer/u);
    expect(() => affected(graph, 'a', { depth: 2.5 })).toThrow(/positive integer/u);
  });
});

describe('parseQuery', () => {
  function parserGraph(): MemoryGraph {
    const graph = makeGraph();
    addNode(graph, 'file:alpha', 'alpha', 'file');
    addNode(graph, 'file:beta', 'beta', 'file');
    addNode(graph, 'repo:gamma', 'gamma', 'repository');
    addNode(graph, 'file:delta', 'delta', 'file');
    addNode(graph, 'mod:core-1', 'core', 'module');
    addNode(graph, 'mod:core-2', 'core', 'module');
    addNode(graph, 'file:go-2', 'go 2', 'file');
    addEdge(graph, 'e-ab', 'file:alpha', 'file:beta');
    addEdge(graph, 'e-bg', 'file:beta', 'repo:gamma');
    return graph;
  }

  it('parses "path A -> B" with default maxHops', () => {
    const result = parseQuery(parserGraph(), 'path alpha -> beta');

    expect(result).toEqual({
      ok: true,
      command: { kind: 'path', sourceId: 'file:alpha', targetId: 'file:beta', maxHops: 8 },
    });
  });

  it('parses "affected X" with default depth 2 and explicit depth', () => {
    const graph = parserGraph();

    expect(parseQuery(graph, 'affected gamma')).toEqual({
      ok: true,
      command: { kind: 'affected', targetId: 'repo:gamma', depth: 2 },
    });
    expect(parseQuery(graph, 'affected gamma 3')).toEqual({
      ok: true,
      command: { kind: 'affected', targetId: 'repo:gamma', depth: 3 },
    });
  });

  it('parses "neighbors X" with optional depth and "all"', () => {
    const graph = parserGraph();

    expect(parseQuery(graph, 'neighbors delta')).toEqual({
      ok: true,
      command: { kind: 'neighbors', targetId: 'file:delta', depth: 1 },
    });
    expect(parseQuery(graph, 'neighbors delta 2')).toEqual({
      ok: true,
      command: { kind: 'neighbors', targetId: 'file:delta', depth: 2 },
    });
    expect(parseQuery(graph, 'neighbors delta all')).toEqual({
      ok: true,
      command: { kind: 'neighbors', targetId: 'file:delta', depth: 'all' },
    });
  });

  it('is case-insensitive for the command keyword and labels', () => {
    const graph = parserGraph();

    expect(parseQuery(graph, 'PATH alpha -> beta').ok).toBe(true);
    expect(parseQuery(graph, 'Affected GAMMA')).toEqual({
      ok: true,
      command: { kind: 'affected', targetId: 'repo:gamma', depth: 2 },
    });
  });

  it('resolves exact ids directly, bypassing label matching', () => {
    const result = parseQuery(parserGraph(), 'affected file:alpha');

    expect(result).toEqual({
      ok: true,
      command: { kind: 'affected', targetId: 'file:alpha', depth: 2 },
    });
  });

  it('returns ambiguous with the full candidate list instead of guessing', () => {
    const result = parseQuery(parserGraph(), 'affected core');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ambiguous');
    if (result.reason !== 'ambiguous') return;
    expect(result.operand).toBe('target');
    expect(result.candidates.map((candidate) => candidate.id)).toEqual(['mod:core-1', 'mod:core-2']);
    expect(result.candidates[0]).toMatchObject({ label: 'core', type: 'module' });
  });

  it('reports not-found for unresolvable names', () => {
    const result = parseQuery(parserGraph(), 'affected zzz');

    expect(result).toEqual({ ok: false, reason: 'not-found', operand: 'target', input: 'zzz' });
  });

  it('rejects syntax errors: empty input, unknown command, malformed path', () => {
    const graph = parserGraph();

    expect(parseQuery(graph, '')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, '   ')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'frobnicate alpha')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'path alpha')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'path -> beta')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'path alpha ->')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'path a -> b -> c')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'affected')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'neighbors')).toMatchObject({ ok: false, reason: 'syntax' });
  });

  it('rejects invalid depths once the name resolves', () => {
    const graph = parserGraph();

    expect(parseQuery(graph, 'neighbors delta 5')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'neighbors delta 0')).toMatchObject({ ok: false, reason: 'syntax' });
    expect(parseQuery(graph, 'affected gamma 0')).toMatchObject({ ok: false, reason: 'syntax' });
  });

  it('prefers the full label over a trailing depth/maxHops token', () => {
    const graph = parserGraph();

    // "go 2" is a real label: the name wins, depth stays default.
    expect(parseQuery(graph, 'neighbors go 2')).toEqual({
      ok: true,
      command: { kind: 'neighbors', targetId: 'file:go-2', depth: 1 },
    });
    // "delta 3" is not a label: strip and read 3 as the depth.
    expect(parseQuery(graph, 'neighbors delta 3')).toEqual({
      ok: true,
      command: { kind: 'neighbors', targetId: 'file:delta', depth: 3 },
    });
    // Same rule for path maxHops.
    expect(parseQuery(graph, 'path alpha -> beta 4')).toEqual({
      ok: true,
      command: { kind: 'path', sourceId: 'file:alpha', targetId: 'file:beta', maxHops: 4 },
    });
  });
});

describe('resolveEntityName', () => {
  it('matches by exact label, prefix, then substring — best tier wins', () => {
    const graph = makeGraph();
    addNode(graph, 'file:core', 'core');
    addNode(graph, 'file:core-utils', 'core utils');
    addNode(graph, 'file:hardcore', 'hardcore');

    // Exact tier beats prefix/substring tiers.
    expect(resolveEntityName(graph, 'core')).toEqual({ status: 'ok', id: 'file:core' });
    // Prefix tier beats substring tier.
    expect(resolveEntityName(graph, 'core u')).toEqual({ status: 'ok', id: 'file:core-utils' });
    // Substring tier.
    expect(resolveEntityName(graph, 'ardcor')).toEqual({ status: 'ok', id: 'file:hardcore' });
    expect(resolveEntityName(graph, 'zzz')).toEqual({ status: 'not-found' });
    expect(resolveEntityName(graph, '   ')).toEqual({ status: 'not-found' });
  });
});

describe('runQuery', () => {
  it('dispatches parsed commands to the matching engine', () => {
    const graph = makeGraph();
    addNode(graph, 'a', 'alpha');
    addNode(graph, 'b', 'beta');
    addEdge(graph, 'e-ab', 'a', 'b');

    const path = runQuery(graph, 'path alpha -> beta');
    expect(path).toMatchObject({ ok: true, kind: 'path' });
    if (path.ok && path.kind === 'path') {
      expect(nodeIds(path.result!)).toEqual(['a', 'b']);
    }

    const reverse = runQuery(graph, 'affected beta');
    expect(reverse).toMatchObject({ ok: true, kind: 'affected' });
    if (reverse.ok && reverse.kind === 'affected') {
      expect(nodeIds(reverse.result)).toEqual(['b', 'a']);
    }

    const hood = runQuery(graph, 'neighbors alpha 1');
    expect(hood).toMatchObject({ ok: true, kind: 'neighbors' });
    if (hood.ok && hood.kind === 'neighbors') {
      expect([...hood.result.nodeIds].sort()).toEqual(['a', 'b']);
      expect([...hood.result.edgeIds]).toEqual(['e-ab']);
    }

    // No route is a result, not an error.
    addNode(graph, 'z', 'zed');
    const noRoute = runQuery(graph, 'path alpha -> zed');
    expect(noRoute).toMatchObject({ ok: true, kind: 'path', result: null });

    // Parse failures pass through untouched.
    expect(runQuery(graph, 'nonsense')).toMatchObject({ ok: false, reason: 'syntax' });
  });
});
