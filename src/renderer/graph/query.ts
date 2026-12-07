import type { Entity, EntityType, Relationship } from '../../shared/contracts';
import type { MemoryGraph } from './build-graph';
import {
  analyzeImportCycles,
  IMPORT_CYCLE_DEFAULT_LENGTH_BOUND,
  type ImportCycleAnalysis,
} from './cycles';
import {
  getNeighborhood,
  suppressedHubTransitIds,
  type GraphNeighborhood,
  type HubTransitSuppressionOptions,
  type NeighborhoodDepth,
} from './neighborhood';
import {
  detectSurprisingConnections,
  SURPRISE_DEFAULT_THRESHOLD,
  type SurpriseDetectionResult,
} from './surprises';

export type RelationshipType = Relationship['type'];

export const RELATIONSHIP_TYPES: readonly RelationshipType[] = Object.freeze([
  'contains',
  'activityOf',
  'related',
  'references',
]);

export const SHORTEST_PATH_DEFAULT_MAX_HOPS = 8;
export const AFFECTED_DEFAULT_DEPTH = 2;
export const NEIGHBORS_DEFAULT_DEPTH: NeighborhoodDepth = 1;
/**
 * Palette-level guard for the `cycles` command: the module contract accepts
 * any positive bound, but enumeration cost grows with the bound and the UI
 * only ever shows the top cycles, so the query language caps it (Graphify's
 * production bound is 5).
 */
export const CYCLES_QUERY_MAX_LENGTH_BOUND = 10;

export interface QueryResultNode {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
  /** Hops from the seed (0 = seed). For paths: position along the path. */
  readonly depth: number;
}

export interface QueryResultEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: RelationshipType;
}

/**
 * Explicit edge-set contract (`_MOC.md:36`): renderers must highlight exactly
 * these nodes/edges and never the induced subgraph between the nodes.
 */
export interface QueryEdgeSet {
  readonly nodes: readonly QueryResultNode[];
  readonly edges: readonly QueryResultEdge[];
}

function nodeRef(graph: MemoryGraph, id: string, depth: number): QueryResultNode {
  const attributes = graph.getNodeAttributes(id);
  return Object.freeze({ id, label: attributes.label, type: attributes.type, depth });
}

function edgeRef(graph: MemoryGraph, id: string): QueryResultEdge {
  return Object.freeze({
    id,
    source: graph.source(id),
    target: graph.target(id),
    type: graph.getEdgeAttributes(id).type,
  });
}

function freezeEdgeSet(nodes: QueryResultNode[], edges: QueryResultEdge[]): QueryEdgeSet {
  return Object.freeze({ nodes: Object.freeze(nodes), edges: Object.freeze(edges) });
}

function requireNode(graph: MemoryGraph, id: string, caller: string): void {
  if (!graph.hasNode(id)) throw new TypeError(`${caller}: unknown node ${id}`);
}

function requirePositiveInteger(value: number, name: string, caller: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`${caller}: ${name} must be a positive integer`);
  }
}

export interface ShortestPathOptions {
  /** Maximum number of hops (edges). Positive integer. Default: 8. */
  readonly maxHops?: number;
  /**
   * 'undirected' (default) walks the undirected projection of the graph;
   * 'outbound' follows edge direction from source to target.
   */
  readonly direction?: 'undirected' | 'outbound';
}

interface PathStep {
  readonly neighborId: string;
  readonly edgeId: string;
}

/**
 * Deterministic expansion steps out of `nodeId`, sorted by (neighborId, edgeId)
 * so equal-length paths always resolve to the same winner (lexicographically
 * smallest discovery order) — never a silent arbitrary pick.
 */
function pathSteps(graph: MemoryGraph, nodeId: string, direction: 'undirected' | 'outbound'): PathStep[] {
  const steps: PathStep[] = [];
  if (direction === 'outbound') {
    for (const edgeId of graph.outEdges(nodeId)) {
      steps.push({ neighborId: graph.target(edgeId), edgeId });
    }
  } else {
    for (const neighborId of graph.neighbors(nodeId)) {
      // graph.edges(u, v) on a directed graph covers both directions.
      const edgeId = graph.edges(nodeId, neighborId).sort()[0]!;
      steps.push({ neighborId, edgeId });
    }
  }
  steps.sort((left, right) => (
    left.neighborId < right.neighborId ? -1
      : left.neighborId > right.neighborId ? 1
        : left.edgeId < right.edgeId ? -1
          : left.edgeId > right.edgeId ? 1
            : 0
  ));
  return steps;
}

/**
 * BFS shortest path between two nodes. Returns an explicit edge set with the
 * nodes in path order, or null when no path exists within maxHops.
 */
export function shortestPath(
  graph: MemoryGraph,
  sourceId: string,
  targetId: string,
  options?: ShortestPathOptions,
): QueryEdgeSet | null {
  requireNode(graph, sourceId, 'shortestPath');
  requireNode(graph, targetId, 'shortestPath');
  const maxHops = options?.maxHops ?? SHORTEST_PATH_DEFAULT_MAX_HOPS;
  requirePositiveInteger(maxHops, 'maxHops', 'shortestPath');
  const direction = options?.direction ?? 'undirected';
  if (direction !== 'undirected' && direction !== 'outbound') {
    throw new TypeError('shortestPath: direction must be undirected or outbound');
  }

  if (sourceId === targetId) {
    return freezeEdgeSet([nodeRef(graph, sourceId, 0)], []);
  }

  // parent: nodeId -> { parent, viaEdge } for reconstruction.
  const parents = new Map<string, { parentId: string; edgeId: string }>();
  const visited = new Set<string>([sourceId]);
  let frontier = [sourceId];
  let distance = 0;
  let reached = false;

  while (frontier.length > 0 && distance < maxHops && !reached) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      for (const step of pathSteps(graph, nodeId, direction)) {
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

  return freezeEdgeSet(
    nodeIds.map((id, index) => nodeRef(graph, id, index)),
    edgeIds.map((id) => edgeRef(graph, id)),
  );
}

export interface AffectedOptions extends HubTransitSuppressionOptions {
  /** Inbound traversal depth. Positive integer. Default: 2. */
  readonly depth?: number;
  /** Restrict traversal to these relationship types. Default: all types. */
  readonly relations?: readonly RelationshipType[];
}

function resolveRelationFilter(relations: readonly RelationshipType[] | undefined): ReadonlySet<RelationshipType> {
  if (relations === undefined) return new Set(RELATIONSHIP_TYPES);
  if (relations.length === 0) {
    throw new TypeError('affected: relations must be a non-empty array when provided');
  }
  for (const relation of relations) {
    if (!RELATIONSHIP_TYPES.includes(relation)) {
      throw new TypeError(`affected: unknown relationship type ${String(relation)}`);
    }
  }
  return new Set(relations);
}

/**
 * Reverse traverse ("what breaks if X changes"): walks inbound edges from the
 * target — every reached node depends on it directly or transitively.
 *
 * Edge-set contract: the result contains exactly the filtered inbound edges of
 * every expanded node (each edge is examined once, at its target's expansion).
 * Super-hubs are included as leaves but never expanded (hub-transit
 * suppression, same policy as focus-BFS in neighborhood.ts).
 */
export function affected(graph: MemoryGraph, targetId: string, options?: AffectedOptions): QueryEdgeSet {
  requireNode(graph, targetId, 'affected');
  const depth = options?.depth ?? AFFECTED_DEFAULT_DEPTH;
  requirePositiveInteger(depth, 'depth', 'affected');
  const relationFilter = resolveRelationFilter(options?.relations);
  const suppressedHubs = suppressedHubTransitIds(graph, new Set([targetId]), options);

  const depths = new Map<string, number>([[targetId, 0]]);
  const edgeIds = new Set<string>();
  let frontier = [targetId];

  while (frontier.length > 0) {
    const next = new Set<string>();
    for (const nodeId of [...frontier].sort()) {
      const nodeDepth = depths.get(nodeId)!;
      if (nodeDepth >= depth) continue;
      if (suppressedHubs?.has(nodeId)) continue; // leaf, never transit
      for (const edgeId of [...graph.inEdges(nodeId)].sort()) {
        if (!relationFilter.has(graph.getEdgeAttributes(edgeId).type)) continue;
        const dependentId = graph.source(edgeId);
        if (!depths.has(dependentId)) {
          depths.set(dependentId, nodeDepth + 1);
          next.add(dependentId);
        }
        edgeIds.add(edgeId);
      }
    }
    frontier = [...next].sort();
  }

  const nodes = [...depths.entries()]
    .map(([id, nodeDepth]) => nodeRef(graph, id, nodeDepth))
    .sort((left, right) => left.depth - right.depth || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const edges = [...edgeIds].sort().map((id) => edgeRef(graph, id));
  return freezeEdgeSet(nodes, edges);
}

// ---------------------------------------------------------------------------
// Structured query parser (honest commands, no fake NL).
// ---------------------------------------------------------------------------

export interface QueryEntityCandidate {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
}

export type QueryCommand =
  | { readonly kind: 'path'; readonly sourceId: string; readonly targetId: string; readonly maxHops: number }
  | { readonly kind: 'affected'; readonly targetId: string; readonly depth: number }
  | { readonly kind: 'neighbors'; readonly targetId: string; readonly depth: NeighborhoodDepth }
  | { readonly kind: 'cycles'; readonly lengthBound: number }
  | { readonly kind: 'surprises'; readonly threshold: number };

export type QueryParseFailure =
  | { readonly ok: false; readonly reason: 'syntax'; readonly message: string }
  | { readonly ok: false; readonly reason: 'not-found'; readonly operand: string; readonly input: string }
  | {
    readonly ok: false;
    readonly reason: 'ambiguous';
    readonly operand: string;
    readonly input: string;
    readonly candidates: readonly QueryEntityCandidate[];
  };

export type QueryParseResult = { readonly ok: true; readonly command: QueryCommand } | QueryParseFailure;

export const QUERY_SYNTAX = 'path A -> B [maxHops] | affected X [depth] | neighbors X [1|2|3|all] | cycles [lengthBound] | surprises [threshold]';

function normalizeText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim().replace(/\s+/gu, ' ');
}

function candidateRef(graph: MemoryGraph, id: string): QueryEntityCandidate {
  const attributes = graph.getNodeAttributes(id);
  return Object.freeze({ id, label: attributes.label, type: attributes.type });
}

type EntityResolution =
  | { readonly status: 'ok'; readonly id: string }
  | { readonly status: 'not-found' }
  | { readonly status: 'ambiguous'; readonly candidates: readonly QueryEntityCandidate[] };

/**
 * Fuzzy label resolution with explicit disambiguation (lesson from Graphify's
 * `path` ambiguity warning): when the best match tier has more than one
 * candidate the caller gets the full candidate list — never a silent guess.
 */
export function resolveEntityName(graph: MemoryGraph, rawName: string): EntityResolution {
  const name = rawName.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (name.length === 0) return { status: 'not-found' };
  if (graph.hasNode(name)) return { status: 'ok', id: name };

  const normalized = normalizeText(name);
  const exact: string[] = [];
  const prefix: string[] = [];
  const substring: string[] = [];
  for (const nodeId of graph.nodes()) {
    const label = normalizeText(graph.getNodeAttribute(nodeId, 'label'));
    if (label === normalized) exact.push(nodeId);
    else if (label.startsWith(normalized)) prefix.push(nodeId);
    else if (label.includes(normalized)) substring.push(nodeId);
  }
  const tier = exact.length > 0 ? exact : prefix.length > 0 ? prefix : substring;
  if (tier.length === 0) return { status: 'not-found' };
  const candidates = Object.freeze(
    tier
      .map((id) => candidateRef(graph, id))
      .sort((left, right) => (
        left.label < right.label ? -1
          : left.label > right.label ? 1
            : left.id < right.id ? -1
              : left.id > right.id ? 1
                : 0
      )),
  );
  if (candidates.length === 1) return { status: 'ok', id: candidates[0]!.id };
  return { status: 'ambiguous', candidates };
}

function syntaxError(message: string): QueryParseFailure {
  return { ok: false, reason: 'syntax', message };
}

function resolutionFailure(
  resolution: Exclude<EntityResolution, { status: 'ok' }>,
  operand: string,
  input: string,
): QueryParseFailure {
  if (resolution.status === 'ambiguous') {
    return { ok: false, reason: 'ambiguous', operand, input, candidates: resolution.candidates };
  }
  return { ok: false, reason: 'not-found', operand, input };
}

interface TrailingNumeric {
  readonly name: string;
  readonly numeric?: number;
}

/**
 * Name-vs-trailing-number rule: the full text is resolved first (a label may
 * legitimately end with a number); only when that fails is a trailing integer
 * stripped and retried as a depth/maxHops argument.
 */
function resolveWithTrailingInteger(graph: MemoryGraph, raw: string): EntityResolution & TrailingNumeric {
  const full = resolveEntityName(graph, raw);
  if (full.status !== 'not-found') return { ...full, name: raw };
  const match = /^(?<name>.+?)\s+(?<numeric>\d+)$/u.exec(raw.normalize('NFKC').trim().replace(/\s+/gu, ' '));
  if (!match?.groups) return { ...full, name: raw };
  const stripped = resolveEntityName(graph, match.groups.name!);
  if (stripped.status === 'not-found') return { ...stripped, name: match.groups.name! };
  return { ...stripped, name: match.groups.name!, numeric: Number.parseInt(match.groups.numeric!, 10) };
}

function resolveWithTrailingDepth(graph: MemoryGraph, raw: string): EntityResolution & { name: string; depthToken?: string } {
  const full = resolveEntityName(graph, raw);
  if (full.status !== 'not-found') return { ...full, name: raw };
  const match = /^(?<name>.+?)\s+(?<token>all|\d+)$/u.exec(raw.normalize('NFKC').trim().replace(/\s+/gu, ' '));
  if (!match?.groups) return { ...full, name: raw };
  const stripped = resolveEntityName(graph, match.groups.name!);
  if (stripped.status === 'not-found') return { ...stripped, name: match.groups.name! };
  return { ...stripped, name: match.groups.name!, depthToken: match.groups.token! };
}

/**
 * Parses the structured query language:
 *   path A -> B [maxHops]   shortest path (default maxHops 8)
 *   affected X [depth]      reverse traverse, who depends on X (default depth 2)
 *   neighbors X [depth]     BFS neighborhood (default depth 1; 1|2|3|all)
 *   cycles [lengthBound]    import cycles between files (default bound 5, max 10)
 *   surprises [threshold]   surprising connections, score >= threshold (default 4)
 *
 * `cycles` and `surprises` take no entity operand — their trailing token is a
 * plain numeric modifier, never a label, so they skip entity resolution.
 */
export function parseQuery(graph: MemoryGraph, input: string): QueryParseResult {
  const text = input.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (text.length === 0) {
    return syntaxError(`Empty query. Syntax: ${QUERY_SYNTAX}`);
  }
  const firstSpace = text.indexOf(' ');
  const keyword = firstSpace === -1 ? text : text.slice(0, firstSpace);
  const rest = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();
  const command = keyword.toLocaleLowerCase('en-US');

  if (command === 'path') {
    const parts = rest.split('->').map((part) => part.trim());
    if (parts.length !== 2 || parts[0]!.length === 0 || parts[1]!.length === 0) {
      return syntaxError(`path expects "path A -> B [maxHops]" with exactly one "->" separator`);
    }
    const source = resolveEntityName(graph, parts[0]!);
    if (source.status !== 'ok') return resolutionFailure(source, 'source', parts[0]!);
    const target = resolveWithTrailingInteger(graph, parts[1]!);
    if (target.status !== 'ok') return resolutionFailure(target, 'target', parts[1]!);
    if (target.numeric !== undefined && target.numeric < 1) {
      return syntaxError('path maxHops must be a positive integer');
    }
    return {
      ok: true,
      command: {
        kind: 'path',
        sourceId: source.id,
        targetId: target.id,
        maxHops: target.numeric ?? SHORTEST_PATH_DEFAULT_MAX_HOPS,
      },
    };
  }

  if (command === 'affected') {
    if (rest.length === 0) return syntaxError('affected expects "affected X [depth]"');
    const target = resolveWithTrailingInteger(graph, rest);
    if (target.status !== 'ok') return resolutionFailure(target, 'target', rest);
    if (target.numeric !== undefined && target.numeric < 1) {
      return syntaxError('affected depth must be a positive integer');
    }
    return {
      ok: true,
      command: { kind: 'affected', targetId: target.id, depth: target.numeric ?? AFFECTED_DEFAULT_DEPTH },
    };
  }

  if (command === 'neighbors') {
    if (rest.length === 0) return syntaxError('neighbors expects "neighbors X [1|2|3|all]"');
    const target = resolveWithTrailingDepth(graph, rest);
    if (target.status !== 'ok') return resolutionFailure(target, 'target', rest);
    let depth: NeighborhoodDepth = NEIGHBORS_DEFAULT_DEPTH;
    if (target.depthToken !== undefined) {
      if (target.depthToken === 'all') {
        depth = 'all';
      } else if (target.depthToken === '1' || target.depthToken === '2' || target.depthToken === '3') {
        depth = Number(target.depthToken) as 1 | 2 | 3;
      } else {
        return syntaxError('neighbors depth must be 1, 2, 3, or all');
      }
    }
    return { ok: true, command: { kind: 'neighbors', targetId: target.id, depth } };
  }

  if (command === 'cycles') {
    if (rest.length === 0) {
      return { ok: true, command: { kind: 'cycles', lengthBound: IMPORT_CYCLE_DEFAULT_LENGTH_BOUND } };
    }
    if (!/^\d+$/u.test(rest)) {
      return syntaxError('cycles expects "cycles [lengthBound]" with a single positive integer');
    }
    const lengthBound = Number.parseInt(rest, 10);
    if (lengthBound < 1 || lengthBound > CYCLES_QUERY_MAX_LENGTH_BOUND) {
      return syntaxError(`cycles lengthBound must be a positive integer up to ${CYCLES_QUERY_MAX_LENGTH_BOUND}`);
    }
    return { ok: true, command: { kind: 'cycles', lengthBound } };
  }

  if (command === 'surprises') {
    if (rest.length === 0) {
      return { ok: true, command: { kind: 'surprises', threshold: SURPRISE_DEFAULT_THRESHOLD } };
    }
    if (!/^\d+(?:\.\d+)?$/u.test(rest)) {
      return syntaxError('surprises expects "surprises [threshold]" with a single non-negative number');
    }
    return { ok: true, command: { kind: 'surprises', threshold: Number.parseFloat(rest) } };
  }

  return syntaxError(`Unknown command "${keyword}". Syntax: ${QUERY_SYNTAX}`);
}

export type QueryRunResult =
  | { readonly ok: true; readonly kind: 'path'; readonly command: QueryCommand; readonly result: QueryEdgeSet | null }
  | { readonly ok: true; readonly kind: 'affected'; readonly command: QueryCommand; readonly result: QueryEdgeSet }
  | { readonly ok: true; readonly kind: 'neighbors'; readonly command: QueryCommand; readonly result: GraphNeighborhood }
  | { readonly ok: true; readonly kind: 'cycles'; readonly command: QueryCommand; readonly result: ImportCycleAnalysis }
  | { readonly ok: true; readonly kind: 'surprises'; readonly command: QueryCommand; readonly result: SurpriseDetectionResult }
  | QueryParseFailure;

/**
 * The analytics engines take plain contract arrays, not a MemoryGraph. The
 * graph's attribute records ARE the snapshot rows (MemoryNodeAttributes
 * extends Entity, MemoryEdgeAttributes extends Relationship, and createGraph
 * ingests every snapshot entity/relationship unfiltered), so runQuery derives
 * the plain arrays straight from the graph — no separate snapshot plumbing.
 */
function snapshotEntities(graph: MemoryGraph): Entity[] {
  return graph.nodes().map((id) => graph.getNodeAttributes(id));
}

function snapshotRelationships(graph: MemoryGraph): Relationship[] {
  return graph.edges().map((id) => graph.getEdgeAttributes(id));
}

/**
 * Single entry point for the Command Palette integration: parse, then run the
 * matching engine. `path` yields result null when no route exists (not an
 * error — render "no path within maxHops"). `cycles` yields the full analysis
 * (cycle list + stats); `surprises` yields the scored edge list + stats.
 */
export function runQuery(graph: MemoryGraph, input: string): QueryRunResult {
  const parsed = parseQuery(graph, input);
  if (!parsed.ok) return parsed;
  const command = parsed.command;
  switch (command.kind) {
    case 'path':
      return {
        ok: true,
        kind: 'path',
        command,
        result: shortestPath(graph, command.sourceId, command.targetId, { maxHops: command.maxHops }),
      };
    case 'affected':
      return {
        ok: true,
        kind: 'affected',
        command,
        result: affected(graph, command.targetId, { depth: command.depth }),
      };
    case 'neighbors':
      return {
        ok: true,
        kind: 'neighbors',
        command,
        result: getNeighborhood(graph, command.targetId, command.depth),
      };
    case 'cycles':
      return {
        ok: true,
        kind: 'cycles',
        command,
        result: analyzeImportCycles(snapshotEntities(graph), snapshotRelationships(graph), {
          lengthBound: command.lengthBound,
        }),
      };
    case 'surprises':
      return {
        ok: true,
        kind: 'surprises',
        command,
        result: detectSurprisingConnections(snapshotEntities(graph), snapshotRelationships(graph), {
          threshold: command.threshold,
        }),
      };
  }
}
