import Graph from 'graphology';
import louvain from 'graphology-communities-louvain';
import type { MemoryGraph } from './build-graph';

/**
 * Data-driven community detection (plan §6.3 P2.1). Louvain in a canonical
 * undirected projection + Graphify post-processing (cluster.py:80-236):
 * oversized split (>25% of the graph), low-cohesion split, stable community
 * IDs against a previous assignment, hub-based naming.
 */

export const MAX_COMMUNITY_FRACTION = 0.25;
export const MIN_SPLIT_SIZE = 10;
export const DEFAULT_COMMUNITY_RESOLUTION = 1.0;
export const DEFAULT_COMMUNITY_MIN_SIZE = 50;
export const DEFAULT_COHESION_THRESHOLD = 0.05;
export const DEFAULT_COMMUNITY_SEED = 42;

export interface CommunityInfo {
  readonly name: string;
  readonly size: number;
  readonly cohesion: number;
}

export interface CommunityDetection {
  readonly nodeCommunity: ReadonlyMap<string, string>;
  readonly communities: ReadonlyMap<string, CommunityInfo>;
}

export interface DetectCommunitiesOptions {
  /** Louvain resolution (>0). >1 = more, smaller communities. Default: 1.0. */
  readonly resolution?: number;
  /** Cohesion split only applies to communities with at least this many nodes. Default: 50. */
  readonly minSize?: number;
  /** Communities at/above minSize with cohesion below this are re-split. Default: 0.05. */
  readonly cohesionThreshold?: number;
  /** Seed for the Louvain RNG (mulberry32). Default: 42. */
  readonly seed?: number;
  /** Previous nodeId -> communityId assignment; IDs are remapped by max overlap. */
  readonly previous?: ReadonlyMap<string, string>;
}

class ImmutableStringMap<V> implements ReadonlyMap<string, V> {
  readonly #values: Map<string, V>;
  readonly [Symbol.toStringTag] = 'ReadonlyMap';

  constructor(entries: Iterable<readonly [string, V]>) {
    this.#values = new Map(entries);
    Object.freeze(this);
  }

  get size(): number {
    return this.#values.size;
  }

  get(key: string): V | undefined {
    return this.#values.get(key);
  }

  has(key: string): boolean {
    return this.#values.has(key);
  }

  entries(): MapIterator<[string, V]> {
    return this.#values.entries();
  }

  keys(): MapIterator<string> {
    return this.#values.keys();
  }

  values(): MapIterator<V> {
    return this.#values.values();
  }

  forEach(
    callback: (value: V, key: string, map: ReadonlyMap<string, V>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.#values) callback.call(thisArg, value, key, this);
  }

  [Symbol.iterator](): MapIterator<[string, V]> {
    return this.#values[Symbol.iterator]();
  }
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Deterministic PRNG (Graphify pins seed=42; we pin the whole sequence). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CanonicalGraph {
  /** Undirected simple weighted copy with sorted node/edge insertion. */
  readonly graph: Graph;
  /** Unweighted simple degree per node, computed on the full graph. */
  readonly degreeById: ReadonlyMap<string, number>;
  /** Canonical edges (a < b), sorted; parallel input edges are collapsed. */
  readonly edges: readonly (readonly [string, string])[];
  readonly nodeIds: readonly string[];
}

/**
 * Rebuilds the input as an undirected, simple, weighted graph with fully
 * sorted insertion order, so the Louvain result cannot depend on the
 * (arbitrary) ingest order of the source MemoryGraph (cluster.py:34-45).
 */
function buildCanonical(source: MemoryGraph): CanonicalGraph {
  const nodeIds: string[] = [];
  source.forEachNode((id) => nodeIds.push(id));
  nodeIds.sort(compareIds);

  const weightByPair = new Map<string, { a: string; b: string; weight: number }>();
  source.forEachEdge((_edge, _attributes, sourceId, targetId) => {
    if (sourceId === targetId) return;
    const a = sourceId < targetId ? sourceId : targetId;
    const b = sourceId < targetId ? targetId : sourceId;
    const key = `${a} ${b}`;
    const entry = weightByPair.get(key);
    if (entry) entry.weight += 1;
    else weightByPair.set(key, { a, b, weight: 1 });
  });
  const pairs = [...weightByPair.values()].sort(
    (left, right) => compareIds(left.a, right.a) || compareIds(left.b, right.b),
  );

  const graph = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });
  for (const id of nodeIds) graph.addNode(id);
  const degreeById = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const edges: [string, string][] = [];
  for (const { a, b, weight } of pairs) {
    graph.addEdge(a, b, { weight });
    degreeById.set(a, degreeById.get(a)! + 1);
    degreeById.set(b, degreeById.get(b)! + 1);
    edges.push([a, b]);
  }
  return { graph, degreeById, edges, nodeIds };
}

function runLouvain(
  canonical: CanonicalGraph,
  members: readonly string[] | undefined,
  resolution: number,
  seed: number,
): Map<number, string[]> {
  const subgraph = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });
  const memberSet = members === undefined ? undefined : new Set(members);
  const scopedIds = canonical.nodeIds.filter((id) => memberSet === undefined || memberSet.has(id));
  for (const id of scopedIds) subgraph.addNode(id);
  for (const [a, b] of canonical.edges) {
    if (memberSet !== undefined && (!memberSet.has(a) || !memberSet.has(b))) continue;
    subgraph.addEdge(a, b, { weight: canonical.graph.getEdgeAttributes(a, b).weight as number });
  }

  const mapping = louvain(subgraph, {
    resolution,
    rng: mulberry32(seed),
    getEdgeWeight: 'weight',
  });
  const groups = new Map<number, string[]>();
  for (const id of scopedIds) {
    const cid = mapping[id]!;
    const group = groups.get(cid);
    if (group) group.push(id);
    else groups.set(cid, [id]);
  }
  return groups;
}

/** Second Louvain pass on a community subgraph (cluster.py:239-254). */
function splitGroup(canonical: CanonicalGraph, members: readonly string[], seed: number): string[][] {
  const memberSet = new Set(members);
  const internalEdges = canonical.edges.filter(([a, b]) => memberSet.has(a) && memberSet.has(b));
  if (internalEdges.length === 0) {
    return [...members].sort(compareIds).map((id) => [id]);
  }
  const subGroups = runLouvain(canonical, members, DEFAULT_COMMUNITY_RESOLUTION, seed);
  if (subGroups.size <= 1) return [[...members].sort(compareIds)];
  return [...subGroups.values()].map((group) => group.sort(compareIds));
}

/**
 * Cohesion = internal / (internal + external) canonical edges of the group.
 * An isolated group (no edges at all) reports 1.
 */
function cohesionOf(canonical: CanonicalGraph, members: readonly string[]): number {
  const memberSet = new Set(members);
  let internal = 0;
  let external = 0;
  for (const [a, b] of canonical.edges) {
    const aIn = memberSet.has(a);
    const bIn = memberSet.has(b);
    if (aIn && bIn) internal += 1;
    else if (aIn || bIn) external += 1;
  }
  if (internal + external === 0) return 1;
  return internal / (internal + external);
}

function cidNumber(cid: string): number {
  const match = /^c(\d+)$/.exec(cid);
  return match ? Number.parseInt(match[1]!, 10) : Number.POSITIVE_INFINITY;
}

function compareCids(left: string, right: string): number {
  const numberOrder = cidNumber(left) - cidNumber(right);
  return numberOrder || compareIds(left, right);
}

/**
 * Remaps fresh community IDs onto a previous assignment by greedy one-to-one
 * max-overlap matching; unmatched communities take the smallest free integer
 * IDs in deterministic (size desc, members asc) order (cluster.py:272-320).
 */
function remapToPrevious(groups: string[][], previous: ReadonlyMap<string, string>): string[] {
  const oldSets = new Map<string, Set<string>>();
  for (const [nodeId, cid] of previous) {
    const set = oldSets.get(cid);
    if (set) set.add(nodeId);
    else oldSets.set(cid, new Set([nodeId]));
  }

  const overlaps: { overlap: number; oldCid: string; newIndex: number }[] = [];
  groups.forEach((members, newIndex) => {
    for (const [oldCid, oldNodes] of oldSets) {
      let overlap = 0;
      for (const member of members) if (oldNodes.has(member)) overlap += 1;
      if (overlap > 0) overlaps.push({ overlap, oldCid, newIndex });
    }
  });
  overlaps.sort((left, right) =>
    right.overlap - left.overlap
    || compareCids(left.oldCid, right.oldCid)
    || left.newIndex - right.newIndex);

  const finalByIndex = new Array<string>(groups.length);
  const usedNumbers = new Set<number>();
  const matchedNew = new Set<number>();
  const matchedOld = new Set<string>();
  for (const { oldCid, newIndex } of overlaps) {
    if (matchedOld.has(oldCid) || matchedNew.has(newIndex)) continue;
    finalByIndex[newIndex] = oldCid;
    matchedOld.add(oldCid);
    matchedNew.add(newIndex);
    const numeric = cidNumber(oldCid);
    if (Number.isFinite(numeric)) usedNumbers.add(numeric);
  }

  let nextId = 0;
  for (let index = 0; index < groups.length; index += 1) {
    if (matchedNew.has(index)) continue;
    while (usedNumbers.has(nextId)) nextId += 1;
    finalByIndex[index] = `c${nextId}`;
    usedNumbers.add(nextId);
    nextId += 1;
  }
  return finalByIndex;
}

function validateOptions(options: DetectCommunitiesOptions): void {
  const caller = 'detectCommunities';
  if (options.resolution !== undefined
    && (typeof options.resolution !== 'number' || !Number.isFinite(options.resolution) || options.resolution <= 0)) {
    throw new TypeError(`${caller}: resolution must be a positive finite number`);
  }
  if (options.minSize !== undefined && (!Number.isInteger(options.minSize) || options.minSize < 1)) {
    throw new TypeError(`${caller}: minSize must be a positive integer`);
  }
  if (options.cohesionThreshold !== undefined
    && (typeof options.cohesionThreshold !== 'number'
      || !Number.isFinite(options.cohesionThreshold)
      || options.cohesionThreshold < 0
      || options.cohesionThreshold > 1)) {
    throw new TypeError(`${caller}: cohesionThreshold must be a finite number between 0 and 1`);
  }
  if (options.seed !== undefined && (!Number.isInteger(options.seed) || options.seed < 0)) {
    throw new TypeError(`${caller}: seed must be a non-negative integer`);
  }
  if (options.previous !== undefined
    && (options.previous === null
      || typeof (options.previous as ReadonlyMap<string, string>).forEach !== 'function'
      || typeof (options.previous as ReadonlyMap<string, string>).get !== 'function')) {
    throw new TypeError(`${caller}: previous must be a ReadonlyMap of node id to community id`);
  }
}

export function detectCommunities(
  graph: MemoryGraph,
  options: DetectCommunitiesOptions = {},
): CommunityDetection {
  if (!graph || typeof graph.forEachNode !== 'function' || typeof graph.forEachEdge !== 'function') {
    throw new TypeError('detectCommunities: graph must be a graphology graph');
  }
  validateOptions(options);
  const resolution = options.resolution ?? DEFAULT_COMMUNITY_RESOLUTION;
  const minSize = options.minSize ?? DEFAULT_COMMUNITY_MIN_SIZE;
  const cohesionThreshold = options.cohesionThreshold ?? DEFAULT_COHESION_THRESHOLD;
  const seed = options.seed ?? DEFAULT_COMMUNITY_SEED;

  const canonical = buildCanonical(graph);
  const totalNodes = canonical.nodeIds.length;

  let groups: string[][] = [];
  if (totalNodes > 0) {
    const connected = canonical.nodeIds.filter((id) => canonical.degreeById.get(id)! > 0);
    if (connected.length > 0) {
      groups = [...runLouvain(canonical, connected, resolution, seed).values()]
        .map((group) => group.sort(compareIds));
    }
    // Isolates become single-node communities (cluster.py:185-189).
    for (const id of canonical.nodeIds) {
      if (canonical.degreeById.get(id) === 0) groups.push([id]);
    }

    // Split oversized communities (cluster.py:209-216).
    const maxSize = Math.max(MIN_SPLIT_SIZE, Math.floor(totalNodes * MAX_COMMUNITY_FRACTION));
    groups = groups.flatMap((group) => (group.length > maxSize ? splitGroup(canonical, group, seed) : [group]));

    // Re-split low-cohesion communities (cluster.py:218-227).
    groups = groups.flatMap((group) => {
      if (group.length < minSize || cohesionOf(canonical, group) >= cohesionThreshold) return [group];
      const splits = splitGroup(canonical, group, seed);
      return splits.length > 1 ? splits : [group];
    });

    // Total order: identical grouping -> identical IDs (cluster.py:229-236).
    groups.sort((left, right) => right.length - left.length || compareIds(left.join(''), right.join('')));
  }

  const cids = options.previous === undefined
    ? groups.map((_group, index) => `c${index}`)
    : remapToPrevious(groups, options.previous);

  const nodeCommunityEntries: [string, string][] = [];
  const communityEntries: [string, CommunityInfo][] = [];
  groups.forEach((members, index) => {
    const cid = cids[index]!;
    for (const member of members) nodeCommunityEntries.push([member, cid]);
    communityEntries.push([cid, Object.freeze({
      name: communityName(graph, canonical, members, cid),
      size: members.length,
      cohesion: cohesionOf(canonical, members),
    })]);
  });
  nodeCommunityEntries.sort((left, right) => compareIds(left[0], right[0]));
  communityEntries.sort((left, right) => compareCids(left[0], right[0]));

  return Object.freeze({
    nodeCommunity: new ImmutableStringMap(nodeCommunityEntries),
    communities: new ImmutableStringMap(communityEntries),
  });
}

/** Names a community after its highest-degree member's label (cluster.py:86-110). */
function communityName(
  graph: MemoryGraph,
  canonical: CanonicalGraph,
  members: readonly string[],
  cid: string,
): string {
  let hub: string | undefined;
  let hubDegree = -1;
  for (const member of [...members].sort(compareIds)) {
    const degree = canonical.degreeById.get(member) ?? 0;
    if (degree > hubDegree) {
      hub = member;
      hubDegree = degree;
    }
  }
  if (hub === undefined) return `Community ${cid}`;
  const label = String(graph.getNodeAttributes(hub).label ?? hub).trim();
  const stripped = label.endsWith('()') ? label.slice(0, -2).trim() : label;
  return stripped === '' ? `Community ${cid}` : stripped;
}
