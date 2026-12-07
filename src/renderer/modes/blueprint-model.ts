import type {
  Entity,
  EntityType,
  ExplorerState,
  Point,
  SnapshotV2,
} from '../../shared/contracts';

export type BlueprintColumn = 0 | 1 | 2 | 3;

export interface BlueprintRow {
  readonly entityId: string;
  readonly type: EntityType;
  readonly label: string;
  readonly column: BlueprintColumn;
  readonly parentId?: string;
  readonly repositoryId?: string;
  readonly domainId?: string;
  readonly displayPath?: string;
  readonly fullPath?: string;
  readonly copyText: string;
  readonly accessibleText: string;
  readonly isSelected: boolean;
  readonly isTemporaryReveal: boolean;
  readonly isExpanded?: boolean;
  readonly isExplicitlyExpanded?: boolean;
  readonly isAutoExpandedByTemporaryReveal?: boolean;
  readonly isExpandedForSelectedItem?: boolean;
  readonly childCount?: number;
  readonly position: Readonly<Point>;
}

const DEFAULT_PATH_LENGTH = 36;
const ACTIVITY_TYPES = new Set<EntityType>(['commit', 'issue', 'pullRequest']);
const CHILD_TYPES = new Set<EntityType>([
  'module', 'artifact', 'file', 'commit', 'issue', 'pullRequest',
]);

const TYPE_LABELS: Readonly<Record<EntityType, string>> = Object.freeze({
  owner: 'Owner',
  domain: 'Domain',
  repository: 'Repository',
  module: 'Module',
  artifact: 'Artifact',
  file: 'File',
  commit: 'Commit',
  issue: 'Issue',
  pullRequest: 'Pull request',
  activityBucket: 'Activity bucket',
});

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/{2,}/gu, '/');
}

export function formatPath(path: string, maximumLength = DEFAULT_PATH_LENGTH): string {
  if (typeof path !== 'string' || path.length === 0) {
    throw new TypeError('path must be a non-empty string');
  }
  if (!Number.isSafeInteger(maximumLength) || maximumLength <= 0) {
    throw new TypeError('maximum path length must be a positive safe integer');
  }
  const normalized = normalizePath(path);
  if (normalized.length <= maximumLength) return normalized;

  const trailingSlash = normalized.endsWith('/');
  const segments = normalized.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 3) return normalized;
  return `${segments[0]}/…/${segments.at(-1)}${trailingSlash ? '/' : ''}`;
}

function blueprintColumn(type: EntityType): BlueprintColumn | undefined {
  if (type === 'domain') return 0;
  if (type === 'repository') return 1;
  if (type === 'module') return 2;
  if (type === 'artifact'
    || type === 'file'
    || type === 'commit'
    || type === 'issue'
    || type === 'pullRequest') return 3;
  return undefined;
}

function repositoryIdFor(entity: Entity): string | undefined {
  return entity.type === 'repository' ? entity.id : entity.repositoryId;
}

function entityPassesChildFilters(entity: Entity, state: Readonly<ExplorerState>): boolean {
  const { filters } = state;
  if (filters.types.length > 0 && !filters.types.includes(entity.type)) return false;
  if (!ACTIVITY_TYPES.has(entity.type)) return true;
  if (filters.from !== undefined
    && (entity.timestamp === undefined || entity.timestamp < filters.from)) return false;
  if (filters.to !== undefined
    && (entity.timestamp === undefined || entity.timestamp > filters.to)) return false;
  return true;
}

function pointFor(snapshot: SnapshotV2, entityId: string): Readonly<Point> {
  const point = snapshot.layouts.blueprint[entityId];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError(`blueprint layout has no finite point for entity ${entityId}`);
  }
  return Object.freeze({ x: point.x, y: point.y });
}

function copyTextFor(entity: Entity): string {
  if (entity.path !== undefined) return entity.path;
  if (entity.sha !== undefined) return entity.sha;
  if (entity.number !== undefined) return `#${entity.number}`;
  return entity.label;
}

function accessibleTextFor(entity: Entity): string {
  const details = [`${TYPE_LABELS[entity.type]}: ${entity.label}`];
  if (entity.path !== undefined) details.push(`Full path: ${entity.path}`);
  if (entity.sha !== undefined) details.push(`SHA: ${entity.sha}`);
  if (entity.number !== undefined) details.push(`Number: ${entity.number}`);
  return details.join('. ');
}

function createRow(
  snapshot: SnapshotV2,
  entity: Entity,
  column: BlueprintColumn,
  state: Readonly<ExplorerState>,
  options: {
    parentId?: string;
    repositoryId?: string;
    isExpanded?: boolean;
    isExplicitlyExpanded?: boolean;
    isAutoExpandedByTemporaryReveal?: boolean;
    isExpandedForSelectedItem?: boolean;
    childCount?: number;
  } = {},
): BlueprintRow {
  const row: BlueprintRow = {
    entityId: entity.id,
    type: entity.type,
    label: entity.label,
    column,
    copyText: copyTextFor(entity),
    accessibleText: accessibleTextFor(entity),
    isSelected: state.selectedEntityId === entity.id,
    isTemporaryReveal: state.temporaryRevealEntityId === entity.id,
    position: pointFor(snapshot, entity.id),
  };
  if (options.parentId !== undefined) {
    (row as { parentId?: string }).parentId = options.parentId;
  }
  if (options.repositoryId !== undefined) {
    (row as { repositoryId?: string }).repositoryId = options.repositoryId;
  }
  if (entity.domainId !== undefined) (row as { domainId?: string }).domainId = entity.domainId;
  if (entity.path !== undefined) {
    (row as { displayPath?: string }).displayPath = formatPath(entity.path);
    (row as { fullPath?: string }).fullPath = entity.path;
  }
  if (options.isExpanded !== undefined) {
    (row as { isExpanded?: boolean }).isExpanded = options.isExpanded;
  }
  if (options.isExplicitlyExpanded !== undefined) {
    (row as { isExplicitlyExpanded?: boolean }).isExplicitlyExpanded = options.isExplicitlyExpanded;
  }
  if (options.isAutoExpandedByTemporaryReveal !== undefined) {
    (row as { isAutoExpandedByTemporaryReveal?: boolean }).isAutoExpandedByTemporaryReveal = (
      options.isAutoExpandedByTemporaryReveal
    );
  }
  if (options.isExpandedForSelectedItem !== undefined) {
    (row as { isExpandedForSelectedItem?: boolean }).isExpandedForSelectedItem = (
      options.isExpandedForSelectedItem
    );
  }
  if (options.childCount !== undefined) {
    (row as { childCount?: number }).childCount = options.childCount;
  }
  return Object.freeze(row);
}

export function buildBlueprintRows(
  snapshot: SnapshotV2,
  state: Readonly<ExplorerState>,
): readonly BlueprintRow[] {
  const entityById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));
  const domains = snapshot.entities.filter((entity) => entity.type === 'domain');
  const validDomainIds = new Set(domains.map((domain) => domain.id));
  const revealedEntity = state.temporaryRevealEntityId === undefined
    ? undefined
    : entityById.get(state.temporaryRevealEntityId);
  const revealedRepositoryId = revealedEntity === undefined
    ? undefined
    : repositoryIdFor(revealedEntity);
  const revealedDomainId = revealedEntity?.type === 'domain'
    ? revealedEntity.id
    : revealedEntity?.domainId;

  const repositories = snapshot.entities
    .filter((entity) => entity.type === 'repository')
    .filter((repository) => repository.domainId !== undefined && validDomainIds.has(repository.domainId))
    .filter((repository) => {
      if (repository.id === revealedRepositoryId) return true;
      if (state.filters.domains.length > 0
        && !state.filters.domains.includes(repository.domainId!)) return false;
      if (state.filters.repositories.length > 0
        && !state.filters.repositories.includes(repository.id)) return false;
      return true;
    });
  const visibleRepositoryIds = new Set(repositories.map((repository) => repository.id));
  const selectedEntity = state.selectedEntityId === undefined
    ? undefined
    : entityById.get(state.selectedEntityId);
  const selectedRepositoryId = selectedEntity !== undefined && CHILD_TYPES.has(selectedEntity.type)
    ? repositoryIdFor(selectedEntity)
    : undefined;
  const explicitExpandedIds = new Set(state.expandedRepositoryIds);
  const expandedRepositoryIds = new Set(
    [...explicitExpandedIds, selectedRepositoryId, revealedRepositoryId]
      .filter((id): id is string => id !== undefined && visibleRepositoryIds.has(id)),
  );

  const containsParentByTarget = new Map<string, string>();
  for (const relationship of [...snapshot.relationships].sort((left, right) => (
    compareText(left.id, right.id)
  ))) {
    if (relationship.type === 'contains' && !containsParentByTarget.has(relationship.target)) {
      containsParentByTarget.set(relationship.target, relationship.source);
    }
  }

  const childRows: BlueprintRow[] = [];
  const moduleCandidates: Array<{
    entity: Entity;
    column: BlueprintColumn;
    parentId: string;
    repositoryId: string;
    isTemporaryReveal: boolean;
  }> = [];
  const requiredModuleIds = new Set<string>();
  for (const entity of snapshot.entities) {
    const column = blueprintColumn(entity.type);
    if (column === undefined || column < 2) continue;
    const repositoryId = repositoryIdFor(entity);
    if (repositoryId === undefined
      || !visibleRepositoryIds.has(repositoryId)
      || !expandedRepositoryIds.has(repositoryId)) continue;
    const repository = entityById.get(repositoryId);
    if (repository?.type !== 'repository'
      || entity.domainId !== repository.domainId) continue;
    const isTemporaryReveal = entity.id === state.temporaryRevealEntityId;

    let parentId = repositoryId;
    const relationshipParentId = containsParentByTarget.get(entity.id);
    if (relationshipParentId !== undefined) {
      const relationshipParent = entityById.get(relationshipParentId);
      if (relationshipParent?.type === 'module'
        && relationshipParent.repositoryId === repositoryId) {
        parentId = relationshipParentId;
      } else if (relationshipParent?.type === 'repository'
        && relationshipParent.id === repositoryId) {
        parentId = relationshipParentId;
      }
    }
    if (entity.type === 'module') {
      moduleCandidates.push({ entity, column, parentId, repositoryId, isTemporaryReveal });
      continue;
    }
    if (!isTemporaryReveal && !entityPassesChildFilters(entity, state)) continue;
    childRows.push(createRow(snapshot, entity, column, state, { parentId, repositoryId }));
    if (entityById.get(parentId)?.type === 'module') requiredModuleIds.add(parentId);
  }

  for (const candidate of moduleCandidates) {
    if (!candidate.isTemporaryReveal
      && !entityPassesChildFilters(candidate.entity, state)
      && !requiredModuleIds.has(candidate.entity.id)) continue;
    childRows.push(createRow(snapshot, candidate.entity, candidate.column, state, {
      parentId: candidate.parentId,
      repositoryId: candidate.repositoryId,
    }));
  }

  const childCounts = new Map<string, number>();
  for (const row of childRows) {
    childCounts.set(row.repositoryId!, (childCounts.get(row.repositoryId!) ?? 0) + 1);
  }
  const repositoryRows = repositories.map((repository) => createRow(
    snapshot,
    repository,
    1,
    state,
    {
      parentId: repository.domainId,
      repositoryId: repository.id,
      isExpanded: expandedRepositoryIds.has(repository.id),
      isExplicitlyExpanded: explicitExpandedIds.has(repository.id),
      isAutoExpandedByTemporaryReveal: !explicitExpandedIds.has(repository.id)
        && revealedRepositoryId === repository.id,
      isExpandedForSelectedItem: selectedRepositoryId === repository.id,
      childCount: childCounts.get(repository.id) ?? 0,
    },
  ));
  const visibleDomainIds = new Set(repositories.map((repository) => repository.domainId!));
  if (revealedDomainId !== undefined && validDomainIds.has(revealedDomainId)) {
    visibleDomainIds.add(revealedDomainId);
  }
  const owner = snapshot.entities.find((entity) => entity.type === 'owner');
  const domainRows = domains
    .filter((domain) => visibleDomainIds.has(domain.id))
    .map((domain) => createRow(snapshot, domain, 0, state, { parentId: owner?.id }));

  return Object.freeze(
    [...domainRows, ...repositoryRows, ...childRows]
      .sort((left, right) => left.column - right.column || compareText(left.entityId, right.entityId)),
  );
}
