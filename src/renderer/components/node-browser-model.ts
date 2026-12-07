import type { Entity, EntityType } from '../../shared/contracts';

/**
 * Display grouping for the node browser. Structural entities lead (repositories
 * and domains first), code content follows alphabetically, and time-based
 * activity buckets sink to the end — they are noise for "jump to a node".
 */
const TYPE_GROUP_ORDER: Readonly<Record<EntityType, number>> = Object.freeze({
  owner: 0,
  domain: 1,
  repository: 2,
  file: 3,
  module: 4,
  artifact: 5,
  commit: 6,
  issue: 7,
  pullRequest: 8,
  activityBucket: 9,
});

function compareLabel(left: Entity, right: Entity): number {
  return left.label.localeCompare(right.label, 'en-US', { sensitivity: 'base' })
    || left.id.localeCompare(right.id, 'en-US');
}

/**
 * Internal implementation symbols leaked from code-graph imports — private
 * methods (`.#animateCamera()`), well-known symbols (`.[Symbol.iterator]()`).
 * They are real entities but pure clutter in a navigation list.
 */
export function isInternalEntityLabel(label: string): boolean {
  return label.startsWith('.#') || label.startsWith('.[Symbol');
}

/** Splits entities into regular entries and hidden internal ones. */
export function partitionInternalEntities(
  entities: readonly Entity[],
): { readonly regular: readonly Entity[]; readonly internal: readonly Entity[] } {
  const regular: Entity[] = [];
  const internal: Entity[] = [];
  for (const entity of entities) {
    (isInternalEntityLabel(entity.label) ? internal : regular).push(entity);
  }
  return Object.freeze({ regular: Object.freeze(regular), internal: Object.freeze(internal) });
}

/**
 * Orders entities for the browser: group rank first, label alphabetical inside
 * a group. Input order never leaks through — ties break on id.
 */
export function orderBrowserEntities(entities: readonly Entity[]): readonly Entity[] {
  return Object.freeze([...entities].sort((left, right) => (
    TYPE_GROUP_ORDER[left.type] - TYPE_GROUP_ORDER[right.type] || compareLabel(left, right)
  )));
}
