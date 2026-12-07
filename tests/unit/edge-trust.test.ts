import { describe, expect, it } from 'vitest';
import Graph from 'graphology';
import { createAppearanceReducers } from '../../src/renderer/graph/appearance-reducers';
import type {
  MemoryEdgeAttributes,
  MemoryGraph,
  MemoryNodeAttributes,
} from '../../src/renderer/graph/create-graph';
import {
  formatEdgeProvenance,
  resolveEdgeTrustStyle,
  UNKNOWN_SOURCE_REF,
} from '../../src/renderer/graph/edge-trust';
import type { Confidence } from '../../src/shared/contracts';

describe('edge trust style mapping (confidence -> Dense Instrument style)', () => {
  it('maps confirmed to the EXTRACTED style: solid, full presence', () => {
    expect(resolveEdgeTrustStyle('confirmed')).toEqual({
      badge: 'EXTRACTED',
      lineStyle: 'solid',
      alphaScale: 1,
      sizeScale: 1,
    });
  });

  it('maps inferred to the INFERRED style: dashed, reduced presence', () => {
    expect(resolveEdgeTrustStyle('inferred')).toEqual({
      badge: 'INFERRED',
      lineStyle: 'dashed',
      alphaScale: 0.72,
      sizeScale: 0.85,
    });
  });

  it('maps a missing confidence to the AMBIGUOUS style: dim, weakest presence', () => {
    expect(resolveEdgeTrustStyle(undefined)).toEqual({
      badge: 'AMBIGUOUS',
      lineStyle: 'dim',
      alphaScale: 0.5,
      sizeScale: 0.7,
    });
    expect(resolveEdgeTrustStyle(null)).toEqual(resolveEdgeTrustStyle(undefined));
    expect(resolveEdgeTrustStyle('unexpected' as unknown as Confidence))
      .toEqual(resolveEdgeTrustStyle(undefined));
  });

  it('orders presence strictly: EXTRACTED > INFERRED > AMBIGUOUS', () => {
    const extracted = resolveEdgeTrustStyle('confirmed');
    const inferred = resolveEdgeTrustStyle('inferred');
    const ambiguous = resolveEdgeTrustStyle(undefined);

    expect(extracted.alphaScale).toBeGreaterThan(inferred.alphaScale);
    expect(inferred.alphaScale).toBeGreaterThan(ambiguous.alphaScale);
    expect(extracted.sizeScale).toBeGreaterThan(inferred.sizeScale);
    expect(inferred.sizeScale).toBeGreaterThan(ambiguous.sizeScale);
  });
});

describe('edge provenance line (Graphify format: relation [CONFIDENCE] · sourceRef)', () => {
  it('formats a confirmed relationship as relation [EXTRACTED] · sourceRef', () => {
    expect(formatEdgeProvenance({
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: 'file.py L13',
    })).toBe('contains [EXTRACTED] · file.py L13');
  });

  it('formats an inferred relationship with the INFERRED badge', () => {
    expect(formatEdgeProvenance({
      type: 'references',
      confidence: 'inferred',
      sourceRef: 'source:0123456789abcdef0123',
    })).toBe('references [INFERRED] · source:0123456789abcdef0123');
  });

  it('flags a missing confidence as AMBIGUOUS instead of guessing', () => {
    expect(formatEdgeProvenance({ type: 'related', sourceRef: 'file.py L13' }))
      .toBe('related [AMBIGUOUS] · file.py L13');
  });

  it('degrades a missing or blank sourceRef to an explicit unknown source', () => {
    expect(formatEdgeProvenance({ type: 'contains', confidence: 'confirmed' }))
      .toBe(`contains [EXTRACTED] · ${UNKNOWN_SOURCE_REF}`);
    expect(formatEdgeProvenance({ type: 'contains', confidence: 'confirmed', sourceRef: '   ' }))
      .toBe(`contains [EXTRACTED] · ${UNKNOWN_SOURCE_REF}`);
  });

  it('trims the sourceRef and is deterministic across calls', () => {
    const edge = { type: 'activityOf' as const, confidence: 'inferred' as const, sourceRef: '  ref  ' };
    const first = formatEdgeProvenance(edge);
    expect(first).toBe('activityOf [INFERRED] · ref');
    expect(formatEdgeProvenance(edge)).toBe(first);
  });
});

describe('edgeReducer applies trust styling by confidence', () => {
  function makeTrustGraph(): MemoryGraph {
    const graph = new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
      type: 'undirected',
      multi: true,
      allowSelfLoops: false,
    });
    for (const id of ['a', 'b', 'c', 'd']) {
      graph.addNode(id, {
        id,
        type: 'repository',
        label: id,
        confidence: 'confirmed',
        sourceRef: 'source:00000000000000000000',
        x: 0,
        y: 0,
        size: 8,
        color: '#6cb6ff',
      });
    }
    const edge = (
      id: string,
      source: string,
      target: string,
      confidence: Confidence | undefined,
    ): MemoryEdgeAttributes => ({
      id,
      source,
      target,
      type: 'contains',
      confidence: confidence as Confidence,
      sourceRef: 'source:00000000000000000000',
      size: 1,
      color: '#343a45',
    });
    graph.addEdgeWithKey('edge-confirmed', 'a', 'b', edge('edge-confirmed', 'a', 'b', 'confirmed'));
    graph.addEdgeWithKey('edge-inferred', 'b', 'c', edge('edge-inferred', 'b', 'c', 'inferred'));
    graph.addEdgeWithKey('edge-unknown', 'c', 'd', edge('edge-unknown', 'c', 'd', undefined));
    return graph;
  }

  function alphaOf(color: string | undefined): number {
    const match = /^rgba\(\d+, \d+, \d+, ([\d.]+)\)$/u.exec(color ?? '');
    expect(match, `expected an rgba() color, got ${color}`).not.toBeNull();
    return Number.parseFloat(match![1]!);
  }

  it('keeps the exact legacy rendering for confirmed (EXTRACTED) edges', () => {
    const graph = makeTrustGraph();
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {});

    expect(reducers.edgeReducer('edge-confirmed', graph.getEdgeAttributes('edge-confirmed')))
      .toEqual({
        hidden: false,
        color: 'rgba(52, 58, 69, 0.14)',
        size: 0.7,
        zIndex: 1,
      });
  });

  it('renders inferred edges quieter than confirmed ones in the same state', () => {
    const graph = makeTrustGraph();
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {});

    const confirmed = reducers.edgeReducer('edge-confirmed', graph.getEdgeAttributes('edge-confirmed'));
    const inferred = reducers.edgeReducer('edge-inferred', graph.getEdgeAttributes('edge-inferred'));

    expect(inferred.hidden).toBe(false);
    expect(alphaOf(inferred.color)).toBeCloseTo(0.14 * 0.72, 10);
    expect(alphaOf(inferred.color)).toBeLessThan(alphaOf(confirmed.color));
    expect(inferred.size).toBeCloseTo(0.7 * 0.85, 10);
    expect(inferred.size).toBeLessThan(confirmed.size!);
  });

  it('dims confidence-less edges below inferred ones (AMBIGUOUS)', () => {
    const graph = makeTrustGraph();
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {});

    const inferred = reducers.edgeReducer('edge-inferred', graph.getEdgeAttributes('edge-inferred'));
    const unknown = reducers.edgeReducer('edge-unknown', graph.getEdgeAttributes('edge-unknown'));

    expect(unknown.hidden).toBe(false);
    expect(alphaOf(unknown.color)).toBeCloseTo(0.14 * 0.5, 10);
    expect(alphaOf(unknown.color)).toBeLessThan(alphaOf(inferred.color));
    expect(unknown.size).toBeCloseTo(0.7 * 0.7, 10);
    expect(unknown.size).toBeLessThan(inferred.size!);
  });

  it('scales the selected state by confidence without changing its z-order', () => {
    const graph = makeTrustGraph();
    // Base size above the 2.1 floor so the confidence scale is not clamped away.
    graph.setEdgeAttribute('edge-confirmed', 'size', 2);
    graph.setEdgeAttribute('edge-inferred', 'size', 2);
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {
      selectedEntityId: 'b',
    });

    const confirmed = reducers.edgeReducer('edge-confirmed', graph.getEdgeAttributes('edge-confirmed'));
    const inferred = reducers.edgeReducer('edge-inferred', graph.getEdgeAttributes('edge-inferred'));

    expect(confirmed.zIndex).toBe(3);
    expect(inferred.zIndex).toBe(3);
    expect(alphaOf(confirmed.color)).toBeCloseTo(0.82, 10);
    expect(alphaOf(inferred.color)).toBeCloseTo(0.82 * 0.72, 10);
    expect(inferred.size).toBeLessThan(confirmed.size!);
  });

  it('is deterministic: identical inputs produce identical output objects', () => {
    const graph = makeTrustGraph();
    const first = createAppearanceReducers(graph, new Set(graph.nodes()), {});
    const second = createAppearanceReducers(graph, new Set(graph.nodes()), {});

    for (const edgeId of graph.edges()) {
      const attributes = graph.getEdgeAttributes(edgeId);
      expect(first.edgeReducer(edgeId, attributes)).toEqual(second.edgeReducer(edgeId, attributes));
    }
  });

  it('keeps the visibility contract: hidden edges stay hidden regardless of confidence', () => {
    const graph = makeTrustGraph();
    const reducers = createAppearanceReducers(graph, new Set(['a', 'b']), {});

    expect(reducers.edgeReducer('edge-confirmed', graph.getEdgeAttributes('edge-confirmed')).hidden)
      .toBe(false);
    expect(reducers.edgeReducer('edge-inferred', graph.getEdgeAttributes('edge-inferred')).hidden)
      .toBe(true);
    expect(reducers.edgeReducer('edge-unknown', graph.getEdgeAttributes('edge-unknown')).hidden)
      .toBe(true);
  });
});
