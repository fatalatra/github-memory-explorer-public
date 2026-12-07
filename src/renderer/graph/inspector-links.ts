import type { Entity, Relationship } from '../../shared/contracts';
import { resolveEdgeTrustStyle, type EdgeTrustBadge } from './edge-trust';

/**
 * P1.2 — Inspector links index for the 50k scale.
 *
 * `App.tsx` used to resolve the Inspector Links tab with a linear scan over
 * every relationship per selected entity (O(E) per selection change). This
 * module builds an endpoint index once per relationships array — O(E) build —
 * and answers "all links of node X" in O(1) (plus O(k) to read k results).
 *
 * Contracts:
 * - Pure and deterministic: buckets preserve input order; nothing is mutated.
 * - Direction semantics match the legacy scan: a self-loop appears in BOTH
 *   `outbound` and `inbound`; duplicate relationships are kept.
 * - Memoization is keyed by the relationships array REFERENCE (WeakMap), which
 *   matches how the snapshot flows through `useMemo` in App.tsx: same
 *   reference ⇒ same index object, zero rebuilds on re-renders.
 */

export interface EntityLinks {
  readonly outbound: readonly Relationship[];
  readonly inbound: readonly Relationship[];
}

export interface InspectorLinksIndex {
  /** O(1) lookup; unknown ids share one frozen empty bucket. */
  linksFor(entityId: string): EntityLinks;
  /** Number of indexed relationships (a self-loop counts once). */
  readonly size: number;
}

const EMPTY_LINKS: EntityLinks = Object.freeze({
  outbound: Object.freeze([]) as readonly Relationship[],
  inbound: Object.freeze([]) as readonly Relationship[],
});

export function buildInspectorLinksIndex(
  relationships: readonly Relationship[],
): InspectorLinksIndex {
  const buckets = new Map<string, { outbound: Relationship[]; inbound: Relationship[] }>();
  const bucketFor = (entityId: string): { outbound: Relationship[]; inbound: Relationship[] } => {
    let bucket = buckets.get(entityId);
    if (bucket === undefined) {
      bucket = { outbound: [], inbound: [] };
      buckets.set(entityId, bucket);
    }
    return bucket;
  };
  for (const relationship of relationships) {
    bucketFor(relationship.source).outbound.push(relationship);
    bucketFor(relationship.target).inbound.push(relationship);
  }
  return {
    size: relationships.length,
    linksFor(entityId: string): EntityLinks {
      return buckets.get(entityId) ?? EMPTY_LINKS;
    },
  };
}

const indexCache = new WeakMap<readonly Relationship[], InspectorLinksIndex>();

/**
 * Memoized accessor: one index per relationships array reference. A fresh
 * array (new snapshot) transparently rebuilds; garbage collection of the
 * array releases the cached index.
 */
export function getInspectorLinksIndex(
  relationships: readonly Relationship[],
): InspectorLinksIndex {
  let index = indexCache.get(relationships);
  if (index === undefined) {
    index = buildInspectorLinksIndex(relationships);
    indexCache.set(relationships, index);
  }
  return index;
}

export type InspectorLinkDirection = 'outbound' | 'inbound';

/** Structurally identical to `InspectorLink` in `components/Inspector.tsx`. */
export interface ResolvedInspectorLink {
  readonly relationship: Relationship;
  readonly entity: Entity;
  readonly direction: InspectorLinkDirection;
}

/**
 * Index-backed replacement for the legacy `inspectorLinks` scan in App.tsx:
 * outbound links first (input order), then inbound. Relationships whose other
 * endpoint is absent from `entityById` are skipped — the index is data-pure,
 * resolution is a separate concern.
 */
export function resolveInspectorLinks(
  relationships: readonly Relationship[],
  entityById: ReadonlyMap<string, Entity>,
  entityId: string | undefined,
): readonly ResolvedInspectorLink[] {
  if (entityId === undefined) return [];
  const { outbound, inbound } = getInspectorLinksIndex(relationships).linksFor(entityId);
  const links: ResolvedInspectorLink[] = [];
  for (const relationship of outbound) {
    const target = entityById.get(relationship.target);
    if (target !== undefined) links.push({ relationship, entity: target, direction: 'outbound' });
  }
  for (const relationship of inbound) {
    const source = entityById.get(relationship.source);
    if (source !== undefined) links.push({ relationship, entity: source, direction: 'inbound' });
  }
  return links;
}

export interface InspectorLinkLike {
  readonly relationship: Relationship;
  readonly direction: InspectorLinkDirection;
}

export interface InspectorLinkGroup<T extends InspectorLinkLike> {
  readonly badge: EdgeTrustBadge;
  readonly relation: Relationship['type'];
  readonly links: readonly T[];
}

const BADGE_RANK: Readonly<Record<EdgeTrustBadge, number>> = {
  EXTRACTED: 0,
  INFERRED: 1,
  AMBIGUOUS: 2,
};

const DIRECTION_RANK: Readonly<Record<InspectorLinkDirection, number>> = {
  outbound: 0,
  inbound: 1,
};

/**
 * Group links for the Inspector Links tab: primary key = trust badge in the
 * Graphify vocabulary (EXTRACTED → INFERRED → AMBIGUOUS, presence order from
 * `edge-trust`), secondary key = relation type (alphabetical). Links inside a
 * group are sorted by label, then direction (outbound first), then
 * relationship id — a total order, so the output is identical for any input
 * permutation.
 */
export function groupInspectorLinks<T extends InspectorLinkLike>(
  links: readonly T[],
  labelOf: (link: T) => string,
): readonly InspectorLinkGroup<T>[] {
  const groups = new Map<string, { badge: EdgeTrustBadge; relation: Relationship['type']; links: T[] }>();
  for (const link of links) {
    const badge = resolveEdgeTrustStyle(link.relationship.confidence).badge;
    const relation = link.relationship.type;
    const key = `${badge}${relation}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { badge, relation, links: [] };
      groups.set(key, group);
    }
    group.links.push(link);
  }
  const ordered = [...groups.values()];
  ordered.sort((left, right) => (
    BADGE_RANK[left.badge] - BADGE_RANK[right.badge]
    || left.relation.localeCompare(right.relation, 'en-US')
  ));
  for (const group of ordered) {
    group.links.sort((left, right) => (
      labelOf(left).localeCompare(labelOf(right), 'en-US')
      || DIRECTION_RANK[left.direction] - DIRECTION_RANK[right.direction]
      || left.relationship.id.localeCompare(right.relationship.id, 'en-US')
    ));
  }
  return ordered;
}
