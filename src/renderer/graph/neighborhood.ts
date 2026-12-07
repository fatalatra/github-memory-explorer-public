import type { MemoryGraph } from './build-graph';

export type NeighborhoodDepth = 1 | 2 | 3 | 'all';

export interface GraphNeighborhood {
  readonly nodeIds: ReadonlySet<string>;
  readonly edgeIds: ReadonlySet<string>;
  /**
   * Hops from the seed (0 = seed) for every visited node. Additive: older
   * producers may omit it, so consumers must treat it as optional.
   */
  readonly depths?: ReadonlyMap<string, number>;
}

class ImmutableReadonlyStringSet implements ReadonlySet<string> {
  readonly #values: Set<string>;
  readonly [Symbol.toStringTag] = 'ReadonlySet';

  constructor(values: Iterable<string>) {
    this.#values = new Set([...values].sort());
    Object.freeze(this);
  }

  get size(): number {
    return this.#values.size;
  }

  has(value: string): boolean {
    return this.#values.has(value);
  }

  entries(): SetIterator<[string, string]> {
    return this.#values.entries();
  }

  keys(): SetIterator<string> {
    return this.#values.keys();
  }

  values(): SetIterator<string> {
    return this.#values.values();
  }

  forEach(
    callback: (value: string, valueAgain: string, set: ReadonlySet<string>) => void,
    thisArg?: unknown,
  ): void {
    for (const value of this.#values) callback.call(thisArg, value, value, this);
  }

  [Symbol.iterator](): SetIterator<string> {
    return this.#values[Symbol.iterator]();
  }
}

export function toImmutableReadonlySet(values: Iterable<string>): ReadonlySet<string> {
  return new ImmutableReadonlyStringSet(values);
}

/**
 * Minimum node degree that can ever qualify as a super-hub. Matches the floor
 * used by Graphify's BFS (`serve.py:740-767`) so small graphs stay untouched.
 */
export const HUB_TRANSIT_DEGREE_FLOOR = 50;

export interface HubTransitSuppressionOptions {
  /** Set to false to restore the legacy flood-through-hubs traversal. Default: true. */
  readonly suppressHubTransit?: boolean;
  /**
   * Explicit degree threshold override (a node with degree >= threshold is a
   * super-hub). Default: max(p99 of the degree distribution, 50).
   */
  readonly hubDegreeThreshold?: number;
}

function computeHubDegreeThreshold(graph: MemoryGraph): number {
  if (graph.order === 0) return HUB_TRANSIT_DEGREE_FLOOR;
  const degrees = graph.nodes().map((nodeId) => graph.degree(nodeId)).sort((left, right) => left - right);
  const p99Index = Math.floor(degrees.length * 0.99);
  return Math.max(HUB_TRANSIT_DEGREE_FLOOR, degrees[p99Index]!);
}

/**
 * The p99 computation is O(n log n) per call, which becomes hot when focus
 * mode recomputes neighborhoods on a 50k-node graph. MemoryGraph instances
 * are treated as immutable once built (createGraph output is never mutated),
 * so the threshold is memoized by graph reference in a WeakMap: repeat BFS
 * calls on the same graph reuse the value, a new graph object recomputes, and
 * entries are collected together with their graphs.
 */
const hubDegreeThresholdCache = new WeakMap<MemoryGraph, number>();

export function resolveHubDegreeThreshold(
  graph: MemoryGraph,
  compute: (graph: MemoryGraph) => number = computeHubDegreeThreshold,
): number {
  const cached = hubDegreeThresholdCache.get(graph);
  if (cached !== undefined) return cached;
  const threshold = compute(graph);
  hubDegreeThresholdCache.set(graph, threshold);
  return threshold;
}

/**
 * Returns the non-seed nodes that must not act as BFS transit (they are still
 * included as leaves), or undefined when suppression is disabled.
 */
export function suppressedHubTransitIds(
  graph: MemoryGraph,
  seedIds: ReadonlySet<string>,
  options?: HubTransitSuppressionOptions,
): ReadonlySet<string> | undefined {
  if (options?.suppressHubTransit === false) return undefined;
  const threshold = options?.hubDegreeThreshold ?? resolveHubDegreeThreshold(graph);
  if (!Number.isFinite(threshold) || threshold < 1) {
    throw new TypeError('hub degree threshold must be a positive finite number');
  }
  const suppressed = new Set<string>();
  for (const nodeId of graph.nodes()) {
    if (!seedIds.has(nodeId) && graph.degree(nodeId) >= threshold) suppressed.add(nodeId);
  }
  return suppressed;
}

function assertDepth(depth: NeighborhoodDepth): void {
  if (depth !== 1 && depth !== 2 && depth !== 3 && depth !== 'all') {
    throw new TypeError('neighborhood depth must be 1, 2, 3, or all');
  }
}

export function getNeighborhood(
  graph: MemoryGraph,
  id: string,
  depth: NeighborhoodDepth,
  hubTransit?: HubTransitSuppressionOptions,
): GraphNeighborhood {
  assertDepth(depth);
  if (!graph.hasNode(id)) throw new TypeError(`unknown node ${id}`);
  const suppressedHubs = suppressedHubTransitIds(graph, new Set([id]), hubTransit);

  const limit = depth === 'all' ? Number.POSITIVE_INFINITY : depth;
  const visited = new Set<string>([id]);
  const depths = new Map<string, number>([[id, 0]]);
  let frontier = [id];
  let distance = 0;

  while (frontier.length > 0 && distance < limit) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      if (suppressedHubs?.has(nodeId)) continue;
      for (const neighborId of graph.neighbors(nodeId).sort()) {
        if (!visited.has(neighborId)) next.add(neighborId);
      }
    }
    frontier = [...next].sort();
    for (const nodeId of frontier) {
      visited.add(nodeId);
      depths.set(nodeId, distance + 1);
    }
    distance += 1;
  }

  const edgeIds = graph.edges().filter((edgeId) => {
    const [source, target] = graph.extremities(edgeId);
    return visited.has(source) && visited.has(target);
  });

  return Object.freeze({
    nodeIds: toImmutableReadonlySet(visited),
    edgeIds: toImmutableReadonlySet(edgeIds),
    depths,
  });
}
