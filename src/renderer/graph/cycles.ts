import type { Entity, Relationship } from '../../shared/contracts';

/**
 * Import cycle detection at the file level (plan §6.3 P2.3; Graphify reference
 * `analyze.py:631-740`): collapse symbol entities into files, build a directed
 * graph from import edges only, enumerate simple cycles up to a length bound,
 * keep the top N in a deterministic order.
 *
 * Pure query module in the style of `query.ts`: plain contracts in, frozen
 * explicit edge-set results out — no UI, no graphology dependency.
 *
 * Import edges are recognized through the external-graph relation vocabulary
 * (`Relationship.relation`, P1.2 relation foundation): `imports`,
 * `imports_from`, `re_exports`. Relationships without `relation` (native git
 * snapshots) carry no import information by definition and yield zero cycles.
 *
 * The `ImportRelationship` intersection keeps this module compiling both
 * before and after the relation field lands in contracts.ts; plain
 * `Relationship[]` stays assignable in both worlds.
 */
export type ImportRelationship = Relationship & { readonly relation?: string };

export const IMPORT_CYCLE_RELATIONS: readonly string[] = Object.freeze([
  'imports',
  'imports_from',
  're_exports',
]);
export const IMPORT_CYCLE_DEFAULT_LENGTH_BOUND = 5;
export const IMPORT_CYCLE_DEFAULT_MAX_CYCLES = 20;

const IMPORT_RELATION_SET: ReadonlySet<string> = new Set(IMPORT_CYCLE_RELATIONS);

export interface ImportCycleEdge {
  /** Relationship id — the explicit edge-set highlight key. */
  readonly id: string;
  /** Source entity id (file/module/artifact, as stored on the relationship). */
  readonly sourceId: string;
  /** Target entity id. */
  readonly targetId: string;
}

export interface ImportCycle {
  /**
   * File identity keys in cycle order (normalized path, or the entity id for
   * a path-less file entity), canonically rotated so the lexicographically
   * smallest file comes first. Direction follows the import edges.
   */
  readonly files: readonly string[];
  /** Number of files in the cycle (== files.length, also the edge step count). */
  readonly length: number;
  /**
   * Every collapsed import relationship of each consecutive file step
   * (including the closing step back to files[0]), grouped in cycle order;
   * parallel edges within one step are sorted by relationship id.
   */
  readonly edges: readonly ImportCycleEdge[];
}

export interface ImportCycleStats {
  /** Distinct files that take part in at least one collapsed import edge. */
  readonly filesWithImports: number;
  /** Collapsed import edges (parallel relationships counted individually). */
  readonly importEdges: number;
  /** Simple cycles found within the length bound, before truncation. */
  readonly cyclesFound: number;
  /** True when cyclesFound exceeds the returned (truncated) cycle list. */
  readonly truncated: boolean;
}

export interface ImportCycleAnalysis {
  readonly cycles: readonly ImportCycle[];
  readonly stats: ImportCycleStats;
}

export interface DetectImportCyclesOptions {
  /**
   * Maximum cycle length in files. Positive integer; self-loops are dropped
   * during the file collapse, so a bound below 2 yields no cycles.
   * Default: 5 (Graphify `length_bound`).
   */
  readonly lengthBound?: number;
  /** Maximum number of cycles returned (the total stays in stats.cyclesFound). Default: 20. */
  readonly maxCycles?: number;
}

function requirePositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`detectImportCycles: ${name} must be a positive integer`);
  }
}

function normalizeFilePath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(/\\/gu, '/').trim();
  return normalized.length === 0 ? undefined : normalized;
}

/**
 * File identity of an entity: a `file` entity *is* the file (its normalized
 * path, falling back to the entity id when no path is stored); a `module` or
 * `artifact` collapses into its file via `path`. Everything else
 * (owner/domain/repository/commit/…) has no file identity.
 */
function resolveFileKey(entity: Entity): string | undefined {
  if (entity.type === 'file') return normalizeFilePath(entity.path) ?? entity.id;
  if (entity.type === 'module' || entity.type === 'artifact') return normalizeFilePath(entity.path);
  return undefined;
}

interface CollapsedImportGraph {
  /** source file key → target file key → edges sorted by relationship id. */
  readonly adjacency: ReadonlyMap<string, ReadonlyMap<string, readonly ImportCycleEdge[]>>;
  readonly filesWithImports: number;
  readonly importEdges: number;
}

function compareId(left: { id: string }, right: { id: string }): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function collapseImportGraph(
  entities: readonly Entity[],
  relationships: readonly ImportRelationship[],
): CollapsedImportGraph {
  const fileKeyByEntityId = new Map<string, string>();
  for (const entity of entities) {
    if (fileKeyByEntityId.has(entity.id)) continue; // upstream builders reject duplicate ids
    const key = resolveFileKey(entity);
    if (key !== undefined) fileKeyByEntityId.set(entity.id, key);
  }

  const adjacency = new Map<string, Map<string, ImportCycleEdge[]>>();
  let importEdges = 0;
  for (const relationship of relationships) {
    const relation = relationship.relation;
    if (relation === undefined || !IMPORT_RELATION_SET.has(relation)) continue;
    const sourceKey = fileKeyByEntityId.get(relationship.source);
    const targetKey = fileKeyByEntityId.get(relationship.target);
    // Unknown endpoints and self-loops (entity-level or collapse-level) are dropped.
    if (sourceKey === undefined || targetKey === undefined || sourceKey === targetKey) continue;
    let targets = adjacency.get(sourceKey);
    if (targets === undefined) {
      targets = new Map();
      adjacency.set(sourceKey, targets);
    }
    let edges = targets.get(targetKey);
    if (edges === undefined) {
      edges = [];
      targets.set(targetKey, edges);
    }
    edges.push({ id: relationship.id, sourceId: relationship.source, targetId: relationship.target });
    importEdges += 1;
  }

  const files = new Set<string>();
  for (const [sourceKey, targets] of adjacency) {
    files.add(sourceKey);
    for (const [targetKey, edges] of targets) {
      files.add(targetKey);
      edges.sort(compareId);
    }
  }
  return { adjacency, filesWithImports: files.size, importEdges };
}

/**
 * Simple-cycle enumeration with a length bound: DFS from each candidate start
 * that may only visit lexicographically larger files, so the start is always
 * the cycle minimum — every directed simple cycle is found exactly once
 * (Johnson's least-vertex pruning without the SCC machinery; the bound keeps
 * the walk shallow, matching Graphify's `length_bound=5` budget).
 */
function enumerateCycleFiles(
  adjacency: ReadonlyMap<string, ReadonlyMap<string, readonly ImportCycleEdge[]>>,
  lengthBound: number,
): string[][] {
  const cycles: string[][] = [];
  const starts = [...adjacency.keys()].sort();
  for (const start of starts) {
    const path: string[] = [start];
    const visited = new Set<string>([start]);
    const walk = (current: string): void => {
      const targets = adjacency.get(current);
      if (targets === undefined) return;
      for (const next of [...targets.keys()].sort()) {
        if (next === start) {
          if (path.length >= 2 && path.length <= lengthBound) cycles.push([...path]);
          continue;
        }
        if (visited.has(next) || next < start || path.length >= lengthBound) continue;
        visited.add(next);
        path.push(next);
        walk(next);
        path.pop();
        visited.delete(next);
      }
    };
    walk(start);
  }
  return cycles;
}

function buildCycle(
  files: readonly string[],
  adjacency: ReadonlyMap<string, ReadonlyMap<string, readonly ImportCycleEdge[]>>,
): ImportCycle {
  const edges: ImportCycleEdge[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const stepEdges = adjacency.get(files[index]!)!.get(files[(index + 1) % files.length]!)!;
    for (const edge of stepEdges) edges.push(edge);
  }
  return Object.freeze({
    files: Object.freeze([...files]),
    length: files.length,
    edges: Object.freeze(edges),
  });
}

/** Lexicographic over the rotated file sequence; first edge id breaks ties. */
function compareCycles(left: ImportCycle, right: ImportCycle): number {
  const shared = Math.min(left.files.length, right.files.length);
  for (let index = 0; index < shared; index += 1) {
    const leftFile = left.files[index]!;
    const rightFile = right.files[index]!;
    if (leftFile < rightFile) return -1;
    if (leftFile > rightFile) return 1;
  }
  if (left.files.length !== right.files.length) return left.files.length - right.files.length;
  const leftEdge = left.edges[0]?.id ?? '';
  const rightEdge = right.edges[0]?.id ?? '';
  return leftEdge < rightEdge ? -1 : leftEdge > rightEdge ? 1 : 0;
}

/**
 * Detects import cycles between files. The result is deterministic for any
 * input order and deeply frozen; `stats.cyclesFound` reports the pre-
 * truncation total so the UI can render "top 20 of N".
 */
export function analyzeImportCycles(
  entities: readonly Entity[],
  relationships: readonly ImportRelationship[],
  options?: DetectImportCyclesOptions,
): ImportCycleAnalysis {
  const lengthBound = options?.lengthBound ?? IMPORT_CYCLE_DEFAULT_LENGTH_BOUND;
  const maxCycles = options?.maxCycles ?? IMPORT_CYCLE_DEFAULT_MAX_CYCLES;
  requirePositiveInteger(lengthBound, 'lengthBound');
  requirePositiveInteger(maxCycles, 'maxCycles');

  const collapsed = collapseImportGraph(entities, relationships);
  const found = enumerateCycleFiles(collapsed.adjacency, lengthBound)
    .map((files) => buildCycle(files, collapsed.adjacency))
    .sort(compareCycles);
  const cycles = found.slice(0, maxCycles);

  return Object.freeze({
    cycles: Object.freeze(cycles),
    stats: Object.freeze({
      filesWithImports: collapsed.filesWithImports,
      importEdges: collapsed.importEdges,
      cyclesFound: found.length,
      truncated: found.length > cycles.length,
    }),
  });
}

/** Cycles-only view of {@link analyzeImportCycles}. */
export function detectImportCycles(
  entities: readonly Entity[],
  relationships: readonly ImportRelationship[],
  options?: DetectImportCyclesOptions,
): readonly ImportCycle[] {
  return analyzeImportCycles(entities, relationships, options).cycles;
}
