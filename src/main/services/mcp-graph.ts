import type { Entity, EntityType, Relationship, SnapshotV2 } from '../../shared/contracts';

/**
 * In-memory graph index over a SnapshotV2 for the MCP server (main process).
 *
 * Process boundary: this module intentionally does NOT import from
 * src/renderer/* (offline policy, separate bundle). BFS, shortest path and
 * reverse traversal are re-implemented locally over plain adjacency lists —
 * the same algorithms as renderer graph/query.ts, minus graphology.
 *
 * Determinism contract (mirrors query.ts): every expansion iterates
 * lexicographically sorted steps, so equal-cost traversals always resolve to
 * the same explicit node/edge sets — never a silent arbitrary pick.
 */

export interface GraphStep {
  readonly neighborId: string;
  readonly edgeId: string;
}

export interface McpNodeRef {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
  /** Hops from the seed (0 = seed). For paths: position along the path. */
  readonly depth: number;
}

export interface McpEdgeRef {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: Relationship['type'];
}

export interface McpEdgeSet {
  readonly nodes: readonly McpNodeRef[];
  readonly edges: readonly McpEdgeRef[];
}

export interface McpEntityCandidate {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
}

export type McpEntityResolution =
  | { readonly status: 'ok'; readonly id: string }
  | { readonly status: 'not-found' }
  | { readonly status: 'ambiguous'; readonly candidates: readonly McpEntityCandidate[] };

export const MCP_SHORTEST_PATH_DEFAULT_MAX_HOPS = 8;
export const MCP_AFFECTED_DEFAULT_DEPTH = 2;
export const MCP_NEIGHBORS_DEFAULT_DEPTH = 1;
export const MCP_GOD_NODES_DEFAULT_TOP_K = 10;

/**
 * God-node degree floor — local mirror of renderer semantic-lod.ts
 * GOD_NODE_MIN_DEGREE (Explorer uses the deterministic floor only).
 */
export const MCP_GOD_NODE_MIN_DEGREE = 50;

/**
 * Mechanical hubs accumulate degree structurally (containment/extraction
 * artifacts), not because they matter — local mirror of semantic-lod.ts
 * MECHANICAL_HUB_TYPES. They never appear in god_nodes results.
 */
const MECHANICAL_HUB_TYPES: ReadonlySet<EntityType> = new Set(['file', 'artifact', 'activityBucket']);

/** Closed union of SnapshotV2 entity types (mirror of shared/schema.ts). */
const KNOWN_ENTITY_TYPES: ReadonlySet<EntityType> = new Set([
  'owner', 'domain', 'repository', 'module', 'artifact', 'file',
  'commit', 'issue', 'pullRequest', 'activityBucket',
]);

/** Local mirror of semantic-lod isGodNode: conservative, type-gated. */
export function isMcpGodNode(type: EntityType | undefined, degree: number): boolean {
  if (type === undefined || !KNOWN_ENTITY_TYPES.has(type)) return false;
  return degree >= MCP_GOD_NODE_MIN_DEGREE && !MECHANICAL_HUB_TYPES.has(type);
}

export interface McpGraph {
  readonly snapshot: SnapshotV2;
  readonly entitiesById: ReadonlyMap<string, Entity>;
  readonly relationshipsById: ReadonlyMap<string, Relationship>;
  /** Incident edge count (outbound + inbound), matching graphology degree. */
  degree(id: string): number;
  /** Deterministic undirected expansion steps, sorted by (neighborId, edgeId). */
  undirectedSteps(id: string): readonly GraphStep[];
  /** Deterministic inbound steps (reverse traversal), sorted by (neighborId, edgeId). */
  inboundSteps(id: string): readonly GraphStep[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortSteps(steps: GraphStep[]): GraphStep[] {
  return steps.sort((left, right) => (
    compareStrings(left.neighborId, right.neighborId) || compareStrings(left.edgeId, right.edgeId)
  ));
}

export function buildMcpGraph(snapshot: SnapshotV2): McpGraph {
  const entitiesById = new Map<string, Entity>();
  for (const entity of snapshot.entities) entitiesById.set(entity.id, entity);
  const relationshipsById = new Map<string, Relationship>();
  const outSteps = new Map<string, GraphStep[]>();
  const inSteps = new Map<string, GraphStep[]>();
  const push = (map: Map<string, GraphStep[]>, key: string, step: GraphStep): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [step]);
    else list.push(step);
  };
  for (const relationship of snapshot.relationships) {
    relationshipsById.set(relationship.id, relationship);
    push(outSteps, relationship.source, { neighborId: relationship.target, edgeId: relationship.id });
    push(inSteps, relationship.target, { neighborId: relationship.source, edgeId: relationship.id });
  }
  const undirected = new Map<string, GraphStep[]>();
  for (const [id, steps] of outSteps) {
    undirected.set(id, sortSteps([...steps, ...(inSteps.get(id) ?? [])]));
  }
  for (const [id, steps] of inSteps) {
    if (!undirected.has(id)) undirected.set(id, sortSteps([...steps]));
  }
  for (const steps of inSteps.values()) sortSteps(steps);

  return {
    snapshot,
    entitiesById,
    relationshipsById,
    degree(id) {
      return (outSteps.get(id)?.length ?? 0) + (inSteps.get(id)?.length ?? 0);
    },
    undirectedSteps(id) {
      return undirected.get(id) ?? [];
    },
    inboundSteps(id) {
      return inSteps.get(id) ?? [];
    },
  };
}

/**
 * Graph cache keyed by snapshot object reference: the index is built once per
 * snapshot instance and reused across tool calls until the repository hands
 * out a new snapshot object.
 */
export const mcpGraphCache: WeakMap<SnapshotV2, McpGraph> = new WeakMap();

export function graphForSnapshot(snapshot: SnapshotV2): McpGraph {
  const cached = mcpGraphCache.get(snapshot);
  if (cached !== undefined) return cached;
  const graph = buildMcpGraph(snapshot);
  mcpGraphCache.set(snapshot, graph);
  return graph;
}

function nodeRef(graph: McpGraph, id: string, depth: number): McpNodeRef {
  const entity = graph.entitiesById.get(id);
  return {
    id,
    label: entity?.label ?? id,
    type: entity?.type ?? 'artifact',
    depth,
  };
}

function edgeRef(graph: McpGraph, id: string): McpEdgeRef {
  const relationship = graph.relationshipsById.get(id);
  if (relationship === undefined) throw new TypeError(`unknown relationship ${id}`);
  return {
    id,
    source: relationship.source,
    target: relationship.target,
    type: relationship.type,
  };
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim().replace(/\s+/gu, ' ');
}

/**
 * Fuzzy label resolution with explicit disambiguation (same tiers as renderer
 * query.ts resolveEntityName): exact id → exact label → prefix → substring.
 * When the winning tier has more than one candidate the caller receives the
 * full sorted candidate list — never a silent guess.
 */
export function resolveMcpEntity(graph: McpGraph, rawName: string): McpEntityResolution {
  if (typeof rawName !== 'string') return { status: 'not-found' };
  const name = rawName.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (name.length === 0) return { status: 'not-found' };
  if (graph.entitiesById.has(name)) return { status: 'ok', id: name };

  const normalized = normalizeText(name);
  const exact: string[] = [];
  const prefix: string[] = [];
  const substring: string[] = [];
  for (const [id, entity] of graph.entitiesById) {
    const label = normalizeText(entity.label);
    if (label === normalized) exact.push(id);
    else if (label.startsWith(normalized)) prefix.push(id);
    else if (label.includes(normalized)) substring.push(id);
  }
  const tier = exact.length > 0 ? exact : prefix.length > 0 ? prefix : substring;
  if (tier.length === 0) return { status: 'not-found' };
  const candidates = tier
    .map((id) => {
      const entity = graph.entitiesById.get(id)!;
      return { id, label: entity.label, type: entity.type };
    })
    .sort((left, right) => (
      compareStrings(left.label, right.label) || compareStrings(left.id, right.id)
    ));
  if (candidates.length === 1) return { status: 'ok', id: candidates[0]!.id };
  return { status: 'ambiguous', candidates };
}

function requirePositiveInteger(value: number, name: string, caller: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`${caller}: ${name} must be a positive integer`);
  }
}

/**
 * Undirected BFS neighborhood around `seedId`, depth-limited. Returns an
 * explicit edge set: exactly the edges examined while expanding nodes inside
 * the depth budget (each edge is added once, at its first expansion).
 */
export function mcpNeighbors(graph: McpGraph, seedId: string, depth: number): McpEdgeSet {
  requirePositiveInteger(depth, 'depth', 'get_neighbors');
  const depths = new Map<string, number>([[seedId, 0]]);
  const edgeIds = new Set<string>();
  let frontier = [seedId];

  while (frontier.length > 0) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      const nodeDepth = depths.get(nodeId)!;
      if (nodeDepth >= depth) continue;
      for (const step of graph.undirectedSteps(nodeId)) {
        edgeIds.add(step.edgeId);
        if (!depths.has(step.neighborId)) {
          depths.set(step.neighborId, nodeDepth + 1);
          next.add(step.neighborId);
        }
      }
    }
    frontier = [...next].sort();
  }

  const nodes = [...depths.entries()]
    .map(([id, nodeDepth]) => nodeRef(graph, id, nodeDepth))
    .sort((left, right) => left.depth - right.depth || compareStrings(left.id, right.id));
  const edges = [...edgeIds].sort().map((id) => edgeRef(graph, id));
  return { nodes, edges };
}

/**
 * BFS shortest path (undirected) between two nodes. Returns the explicit edge
 * set with nodes in path order, or null when no path exists within maxHops.
 */
export function mcpShortestPath(
  graph: McpGraph,
  sourceId: string,
  targetId: string,
  maxHops: number,
): McpEdgeSet | null {
  requirePositiveInteger(maxHops, 'maxHops', 'shortest_path');
  if (sourceId === targetId) return { nodes: [nodeRef(graph, sourceId, 0)], edges: [] };

  const parents = new Map<string, { parentId: string; edgeId: string }>();
  const visited = new Set<string>([sourceId]);
  let frontier = [sourceId];
  let distance = 0;
  let reached = false;

  while (frontier.length > 0 && distance < maxHops && !reached) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      for (const step of graph.undirectedSteps(nodeId)) {
        if (visited.has(step.neighborId)) continue;
        visited.add(step.neighborId);
        parents.set(step.neighborId, { parentId: nodeId, edgeId: step.edgeId });
        next.add(step.neighborId);
        if (step.neighborId === targetId) {
          reached = true;
          break;
        }
      }
      if (reached) break;
    }
    frontier = [...next].sort();
    distance += 1;
  }

  if (!reached) return null;

  const nodeIds: string[] = [targetId];
  const edgeIds: string[] = [];
  let cursor = targetId;
  while (cursor !== sourceId) {
    const parent = parents.get(cursor)!;
    edgeIds.push(parent.edgeId);
    cursor = parent.parentId;
    nodeIds.push(cursor);
  }
  nodeIds.reverse();
  edgeIds.reverse();

  return {
    nodes: nodeIds.map((id, index) => nodeRef(graph, id, index)),
    edges: edgeIds.map((id) => edgeRef(graph, id)),
  };
}

/**
 * Reverse traverse ("what breaks if X changes"): walks inbound edges from the
 * target — every reached node depends on it directly or transitively.
 * Explicit edge set: exactly the inbound edges examined at each expansion.
 */
export function mcpAffected(graph: McpGraph, targetId: string, depth: number): McpEdgeSet {
  requirePositiveInteger(depth, 'depth', 'affected');
  const depths = new Map<string, number>([[targetId, 0]]);
  const edgeIds = new Set<string>();
  let frontier = [targetId];

  while (frontier.length > 0) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      const nodeDepth = depths.get(nodeId)!;
      if (nodeDepth >= depth) continue;
      for (const step of graph.inboundSteps(nodeId)) {
        edgeIds.add(step.edgeId);
        if (!depths.has(step.neighborId)) {
          depths.set(step.neighborId, nodeDepth + 1);
          next.add(step.neighborId);
        }
      }
    }
    frontier = [...next].sort();
  }

  const nodes = [...depths.entries()]
    .map(([id, nodeDepth]) => nodeRef(graph, id, nodeDepth))
    .sort((left, right) => left.depth - right.depth || compareStrings(left.id, right.id));
  const edges = [...edgeIds].sort().map((id) => edgeRef(graph, id));
  return { nodes, edges };
}

export interface McpGodNode {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
  readonly degree: number;
}

/** Top-K god nodes by degree, excluding mechanical hub types (isMcpGodNode). */
export function mcpGodNodes(graph: McpGraph, topK: number): readonly McpGodNode[] {
  requirePositiveInteger(topK, 'topK', 'god_nodes');
  const ranked: McpGodNode[] = [];
  for (const [id, entity] of graph.entitiesById) {
    const degree = graph.degree(id);
    if (!isMcpGodNode(entity.type, degree)) continue;
    ranked.push({ id, label: entity.label, type: entity.type, degree });
  }
  ranked.sort((left, right) => right.degree - left.degree || compareStrings(left.id, right.id));
  return ranked.slice(0, topK);
}
