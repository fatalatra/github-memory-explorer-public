import type { Confidence, EntityType, Relationship } from '../../shared/contracts';
import { resolveEdgeTrustStyle, type EdgeTrustBadge } from './edge-trust';
import { isGodNode } from './semantic-lod';

/**
 * P2.2 surprising connections (graphify_vs_explorer.md §6.3, Graphify
 * analyze.py:124-153,194-265): a composite-heuristic scorer that surfaces
 * edges a structural scan would never show, each with a human-readable `why`.
 *
 * Explorer adaptations (until Leiden communities land):
 *  - "cross file-type" → dropped (SnapshotV2 has no file-type axis);
 *  - "cross-community" → cross-domain, resolved through the contains
 *    hierarchy (owner → domain → repository → …), with `repositoryId` /
 *    `domainId` entity fields as a fallback when the chain is unreachable;
 *  - god/hub detection reuses `isGodNode` from semantic-lod (deterministic
 *    degree floor 50, mechanical-hub noise filter).
 *
 * Structural `contains`/`activityOf` edges and self-loops are the skeleton,
 * not a surprise, and are excluded before scoring — the Graphify
 * resolver-noise suppression.
 *
 * Pure module: no UI, no MemoryGraph — the Command Palette (`surprises`
 * query) and the warm-metal `#c9a06a` edge highlight wire in later.
 */

export const SURPRISE_DEFAULT_THRESHOLD = 4;
export const SURPRISE_DEFAULT_LIMIT = 20;
/** A node with degree ≤ this is "peripheral" for the peripheral→hub bonus. */
export const PERIPHERAL_MAX_DEGREE = 2;

export const SURPRISE_WEIGHTS = Object.freeze({
  confidence: Object.freeze({ EXTRACTED: 1, INFERRED: 2, AMBIGUOUS: 3 } as Record<EdgeTrustBadge, number>),
  crossRepository: 2,
  crossDomain: 1,
  peripheralToHub: 1,
});

/**
 * Minimal entity shape the scorer needs. `Entity` from shared/contracts is
 * structurally assignable; the frozen `relation?`-carrying Relationship
 * (agent A) is likewise assignable to `SurpriseEdgeInput`.
 */
export interface SurpriseEntityInput {
  readonly id: string;
  readonly type: EntityType;
  readonly label?: string;
  readonly repositoryId?: string;
  readonly domainId?: string;
}

export interface SurpriseEdgeInput {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: Relationship['type'];
  readonly confidence?: Confidence | null;
  /** Graphify relation vocabulary (e.g. `semantically_similar_to`), when present. */
  readonly relation?: string;
}

export interface SurpriseEdgeRef {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly type: Relationship['type'];
  readonly relation?: string;
}

export interface Surprise {
  readonly edge: SurpriseEdgeRef;
  readonly score: number;
  /** Human-readable reasons, in the fixed order the heuristics fired. */
  readonly why: readonly string[];
}

export interface SurpriseStats {
  /** Relationships received as input. */
  readonly examined: number;
  /** Structural skeleton / activity / self-loop edges excluded before scoring. */
  readonly excludedStructural: number;
  /** Edges with an endpoint missing from the entity set. */
  readonly excludedDangling: number;
  /** Edges that received a composite score. */
  readonly scored: number;
  /** Scored edges at or above the threshold. */
  readonly aboveThreshold: number;
  /** Surprises returned after the top-N limit. */
  readonly returned: number;
}

export interface SurpriseDetectionResult {
  readonly surprises: readonly Surprise[];
  readonly stats: SurpriseStats;
}

export interface SurpriseDetectionOptions {
  /** Minimum composite score. Default: 4 (SURPRISE_DEFAULT_THRESHOLD). */
  readonly threshold?: number;
  /** Maximum surprises returned. Positive integer. Default: 20. */
  readonly limit?: number;
}

/** Edge types that form the structural skeleton — never a surprise. */
const STRUCTURAL_EDGE_TYPES: ReadonlySet<Relationship['type']> = new Set(['contains', 'activityOf']);

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nodeName(entity: SurpriseEntityInput | undefined, id: string): string {
  const label = entity?.label?.trim();
  return label === undefined || label === '' ? id : label;
}

/**
 * Undirected degree over every relationship with both endpoints known.
 * Structural edges count toward degree: a repository's god-ness comes from
 * its containment mass, exactly as in semantic-lod's materialization input.
 */
function computeDegrees(
  entities: ReadonlyMap<string, SurpriseEntityInput>,
  relationships: readonly SurpriseEdgeInput[],
): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const edge of relationships) {
    if (edge.source === edge.target) continue;
    if (!entities.has(edge.source) || !entities.has(edge.target)) continue;
    degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
  }
  return degrees;
}

/**
 * Contains-hierarchy ancestor resolution. Walks upward (child → parent via
 * `contains` edges, where source contains target) and returns the nearest
 * `repository` and `domain` ancestors; ties at the same depth break by the
 * lexicographically smallest id so the result never depends on input order.
 * Falls back to the entity's `repositoryId` / `domainId` fields when the
 * contains chain does not reach one.
 */
function buildAncestorResolver(entities: ReadonlyMap<string, SurpriseEntityInput>, containsEdges: readonly SurpriseEdgeInput[]) {
  const parentsOf = new Map<string, string[]>();
  for (const edge of containsEdges) {
    if (!entities.has(edge.source) || !entities.has(edge.target) || edge.source === edge.target) continue;
    const parents = parentsOf.get(edge.target);
    if (parents === undefined) parentsOf.set(edge.target, [edge.source]);
    else parents.push(edge.source);
  }
  for (const parents of parentsOf.values()) parents.sort(compareIds);

  interface Ancestors { readonly repositoryId?: string; readonly domainId?: string }
  const cache = new Map<string, Ancestors>();

  function resolve(id: string): Ancestors {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    // Seed before walking so contains cycles terminate on the partial result.
    const partial: { repositoryId?: string; domainId?: string } = {};
    cache.set(id, partial);
    // BFS upward: collect every ancestor of the wanted type at the nearest
    // depth, then break the tie by the lexicographically smallest id.
    const nearest = { repository: [] as string[], domain: [] as string[] };
    let frontier = parentsOf.get(id) ?? [];
    const seen = new Set<string>([id]);
    while (frontier.length > 0 && (nearest.repository.length === 0 || nearest.domain.length === 0)) {
      const levelRepos: string[] = [];
      const levelDomains: string[] = [];
      const next: string[] = [];
      for (const parentId of frontier) {
        if (seen.has(parentId)) continue;
        seen.add(parentId);
        const parent = entities.get(parentId)!;
        if (parent.type === 'repository') levelRepos.push(parentId);
        if (parent.type === 'domain') levelDomains.push(parentId);
        for (const grandParent of parentsOf.get(parentId) ?? []) {
          if (!seen.has(grandParent)) next.push(grandParent);
        }
      }
      if (nearest.repository.length === 0) nearest.repository = levelRepos;
      if (nearest.domain.length === 0) nearest.domain = levelDomains;
      frontier = next;
    }
    if (nearest.repository.length > 0) partial.repositoryId = nearest.repository.sort(compareIds)[0]!;
    if (nearest.domain.length > 0) partial.domainId = nearest.domain.sort(compareIds)[0]!;
    return partial;
  }

  return (entity: SurpriseEntityInput): Ancestors => {
    // A repository is its own repository ancestor (likewise for domains) —
    // otherwise an edge ending at a repository could never be cross-anything.
    const resolved = resolve(entity.id);
    return Object.freeze({
      repositoryId: entity.type === 'repository' ? entity.id : (resolved.repositoryId ?? entity.repositoryId),
      domainId: entity.type === 'domain' ? entity.id : (resolved.domainId ?? entity.domainId),
    });
  };
}

interface ScoreBreakdown {
  readonly score: number;
  readonly why: string[];
}

function scoreEdge(
  edge: SurpriseEdgeInput,
  entities: ReadonlyMap<string, SurpriseEntityInput>,
  degrees: ReadonlyMap<string, number>,
  ancestorsOf: (entity: SurpriseEntityInput) => { readonly repositoryId?: string; readonly domainId?: string },
): ScoreBreakdown {
  const why: string[] = [];
  let score = 0;

  const badge = resolveEdgeTrustStyle(edge.confidence).badge;
  const confidenceWeight = SURPRISE_WEIGHTS.confidence[badge];
  score += confidenceWeight;
  why.push(`confidence ${badge} (+${confidenceWeight})`);

  const source = entities.get(edge.source)!;
  const target = entities.get(edge.target)!;
  const sourceAncestors = ancestorsOf(source);
  const targetAncestors = ancestorsOf(target);
  const sourceRepo = sourceAncestors.repositoryId;
  const targetRepo = targetAncestors.repositoryId;

  if (sourceRepo !== undefined && targetRepo !== undefined && sourceRepo !== targetRepo) {
    score += SURPRISE_WEIGHTS.crossRepository;
    why.push(
      `cross-repository (+${SURPRISE_WEIGHTS.crossRepository}): `
      + `${nodeName(entities.get(sourceRepo), sourceRepo)} ↔ ${nodeName(entities.get(targetRepo), targetRepo)}`,
    );
  } else if (
    sourceRepo !== undefined
    && sourceRepo === targetRepo
    && sourceAncestors.domainId !== undefined
    && targetAncestors.domainId !== undefined
    && sourceAncestors.domainId !== targetAncestors.domainId
  ) {
    score += SURPRISE_WEIGHTS.crossDomain;
    why.push(
      `cross-domain (+${SURPRISE_WEIGHTS.crossDomain}): `
      + `${nodeName(entities.get(sourceAncestors.domainId), sourceAncestors.domainId)} ↔ `
      + `${nodeName(entities.get(targetAncestors.domainId), targetAncestors.domainId)} `
      + `within ${nodeName(entities.get(sourceRepo), sourceRepo)}`,
    );
  }

  const sourceDegree = degrees.get(edge.source) ?? 0;
  const targetDegree = degrees.get(edge.target) ?? 0;
  const sourceIsHub = isGodNode(source.type, sourceDegree);
  const targetIsHub = isGodNode(target.type, targetDegree);
  const peripheralToHub = (sourceDegree <= PERIPHERAL_MAX_DEGREE && targetIsHub)
    || (targetDegree <= PERIPHERAL_MAX_DEGREE && sourceIsHub);
  if (peripheralToHub) {
    const hub = sourceIsHub ? source : target;
    const hubDegree = sourceIsHub ? sourceDegree : targetDegree;
    const peripheral = sourceIsHub ? target : source;
    const peripheralDegree = sourceIsHub ? targetDegree : sourceDegree;
    score += SURPRISE_WEIGHTS.peripheralToHub;
    why.push(
      `peripheral→hub (+${SURPRISE_WEIGHTS.peripheralToHub}): `
      + `${nodeName(peripheral, peripheral.id)} (degree ${peripheralDegree}) → `
      + `god node ${nodeName(hub, hub.id)} (degree ${hubDegree})`,
    );
  }

  return { score, why };
}

/**
 * Score every non-structural edge and return the top surprises, each with a
 * `why` explanation. Deterministic: ties break by edge id, all inputs are
 * indexed before use, and the result (including stats) is deeply frozen.
 */
export function detectSurprisingConnections(
  entities: readonly SurpriseEntityInput[],
  relationships: readonly SurpriseEdgeInput[],
  options?: SurpriseDetectionOptions,
): SurpriseDetectionResult {
  const threshold = options?.threshold ?? SURPRISE_DEFAULT_THRESHOLD;
  if (!Number.isFinite(threshold)) {
    throw new TypeError('detectSurprisingConnections: threshold must be a finite number');
  }
  const limit = options?.limit ?? SURPRISE_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('detectSurprisingConnections: limit must be a positive integer');
  }

  const entityMap = new Map<string, SurpriseEntityInput>();
  for (const entity of entities) {
    if (!entityMap.has(entity.id)) entityMap.set(entity.id, entity);
  }
  const degrees = computeDegrees(entityMap, relationships);
  const ancestorsOf = buildAncestorResolver(
    entityMap,
    relationships.filter((edge) => edge.type === 'contains'),
  );

  let excludedStructural = 0;
  let excludedDangling = 0;
  const surprises: Surprise[] = [];
  let aboveThreshold = 0;

  for (const edge of relationships) {
    if (edge.source === edge.target || STRUCTURAL_EDGE_TYPES.has(edge.type)) {
      excludedStructural += 1;
      continue;
    }
    if (!entityMap.has(edge.source) || !entityMap.has(edge.target)) {
      excludedDangling += 1;
      continue;
    }
    const { score, why } = scoreEdge(edge, entityMap, degrees, ancestorsOf);
    if (score < threshold) continue;
    aboveThreshold += 1;
    const edgeRef: SurpriseEdgeRef = edge.relation === undefined
      ? Object.freeze({ id: edge.id, source: edge.source, target: edge.target, type: edge.type })
      : Object.freeze({ id: edge.id, source: edge.source, target: edge.target, type: edge.type, relation: edge.relation });
    surprises.push(Object.freeze({ edge: edgeRef, score, why: Object.freeze(why) }));
  }

  surprises.sort((left, right) => right.score - left.score || compareIds(left.edge.id, right.edge.id));
  const top = Object.freeze(surprises.slice(0, limit));

  return Object.freeze({
    surprises: top,
    stats: Object.freeze({
      examined: relationships.length,
      excludedStructural,
      excludedDangling,
      scored: relationships.length - excludedStructural - excludedDangling,
      aboveThreshold,
      returned: top.length,
    }),
  });
}
