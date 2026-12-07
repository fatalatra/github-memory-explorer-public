import type {
  Entity,
  EntityType,
  ExplorerState,
  Point,
  SnapshotV2,
} from '../../shared/contracts';
import { createGraph } from '../graph/create-graph';
import { LayoutRegistry } from '../graph/layout-registry';
import {
  getNeighborhood,
  toImmutableReadonlySet,
} from '../graph/neighborhood';

export const GALAXY_STRUCTURE_RATIO = 0.8;
export const GALAXY_ACTIVITY_RATIO = 0.45;
/** Lowest stable ratio used when a semantic projection needs all filtered entities. */
export const GALAXY_FULL_DETAIL_RATIO = 0.001;

const GLOBAL_TYPES = new Set<EntityType>(['owner', 'domain', 'repository']);
const STRUCTURE_TYPES = new Set<EntityType>(['module', 'artifact']);
const ACTIVITY_TYPES = new Set<EntityType>([
  'commit', 'issue', 'pullRequest', 'activityBucket',
]);

export interface GalaxyBreadcrumbItem {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
}

export interface GalaxyLabel {
  readonly id: string;
  readonly label: string;
  readonly type: EntityType;
  readonly priority: number;
}

export interface GalaxyMaterialization {
  readonly visibleIds: ReadonlySet<string>;
  readonly labelIds: ReadonlySet<string>;
  readonly forcedLabelIds: readonly string[];
  readonly labels: readonly GalaxyLabel[];
  readonly layout: Readonly<Record<string, Readonly<Point>>>;
  readonly breadcrumb: readonly GalaxyBreadcrumbItem[];
  readonly focusActive: boolean;
  readonly cameraRatio: number;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function entityDomainId(entity: Entity): string | undefined {
  return entity.type === 'domain' ? entity.id : entity.domainId;
}

function entityRepositoryId(entity: Entity): string | undefined {
  return entity.type === 'repository' ? entity.id : entity.repositoryId;
}

function isOrientationAnchor(entity: Entity): boolean {
  return GLOBAL_TYPES.has(entity.type);
}

function isVisibleAtRatio(entity: Entity, cameraRatio: number): boolean {
  if (GLOBAL_TYPES.has(entity.type)) return true;
  if (STRUCTURE_TYPES.has(entity.type)) return cameraRatio <= GALAXY_STRUCTURE_RATIO;
  if (ACTIVITY_TYPES.has(entity.type)) return cameraRatio <= GALAXY_ACTIVITY_RATIO;
  return false;
}

function parseDateBound(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function matchesDateFilters(
  entity: Entity,
  filters: ExplorerState['filters'],
): boolean {
  if (isOrientationAnchor(entity)) return true;
  const from = parseDateBound(filters.from);
  const to = parseDateBound(filters.to);
  if (from === undefined && to === undefined) return true;
  if (entity.timestamp === undefined) return false;
  const timestamp = Date.parse(entity.timestamp);
  if (!Number.isFinite(timestamp)) return false;
  return (from === undefined || timestamp >= from) && (to === undefined || timestamp <= to);
}

function matchesStructuralScope(
  entity: Entity,
  state: ExplorerState,
  entitiesById: ReadonlyMap<string, Entity>,
): boolean {
  const scope = state.structuralScope;
  if (scope === undefined || !entitiesById.has(scope.id)) return true;
  if (scope.kind === 'owner') return true;
  if (entity.type === 'owner') return true;
  if (scope.kind === 'domain') return entityDomainId(entity) === scope.id;

  const repository = entitiesById.get(scope.id);
  if (repository?.type !== 'repository') return true;
  if (entity.type === 'domain') return entity.id === repository.domainId;
  return entityRepositoryId(entity) === repository.id;
}

function matchesFilters(
  entity: Entity,
  state: ExplorerState,
  entitiesById: ReadonlyMap<string, Entity>,
  repositoryFilterDomainIds: ReadonlySet<string>,
): boolean {
  if (!matchesStructuralScope(entity, state, entitiesById)) return false;
  const { filters } = state;
  const domainId = entityDomainId(entity);
  const repositoryId = entityRepositoryId(entity);

  if (filters.domains.length > 0
    && entity.type !== 'owner'
    && (domainId === undefined || !filters.domains.includes(domainId))) {
    return false;
  }

  if (filters.repositories.length > 0) {
    if (entity.type === 'domain') {
      if (!repositoryFilterDomainIds.has(entity.id)) return false;
    } else if (entity.type !== 'owner'
      && (repositoryId === undefined || !filters.repositories.includes(repositoryId))) {
      return false;
    }
  }

  if (!isOrientationAnchor(entity)
    && filters.types.length > 0
    && !filters.types.includes(entity.type)) {
    return false;
  }
  return matchesDateFilters(entity, filters);
}

function createBreadcrumb(
  selectedEntity: Entity | undefined,
  entities: readonly Entity[],
  entitiesById: ReadonlyMap<string, Entity>,
): readonly GalaxyBreadcrumbItem[] {
  if (selectedEntity === undefined) return Object.freeze([]);
  const ids: string[] = [];
  const owner = entities.find((entity) => entity.type === 'owner');
  if (owner !== undefined) ids.push(owner.id);

  const domainId = entityDomainId(selectedEntity);
  if (domainId !== undefined) ids.push(domainId);
  const repositoryId = entityRepositoryId(selectedEntity);
  if (repositoryId !== undefined) ids.push(repositoryId);
  ids.push(selectedEntity.id);

  const seen = new Set<string>();
  const items: GalaxyBreadcrumbItem[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entity = entitiesById.get(id);
    if (entity === undefined) continue;
    items.push(Object.freeze({ id: entity.id, label: entity.label, type: entity.type }));
  }
  return Object.freeze(items);
}

function labelPriority(entity: Entity, selectedEntityId: string | undefined): number {
  if (entity.id === selectedEntityId) return 0;
  if (entity.type === 'repository') return 1;
  if (entity.type === 'domain') return 2;
  if (entity.type === 'owner') return 3;
  if (STRUCTURE_TYPES.has(entity.type)) return 4;
  if (ACTIVITY_TYPES.has(entity.type)) return 5;
  return 6;
}

function createLabels(
  visibleIds: ReadonlySet<string>,
  selectedEntityId: string | undefined,
  entitiesById: ReadonlyMap<string, Entity>,
): readonly GalaxyLabel[] {
  const labels = [...visibleIds]
    .map((id) => entitiesById.get(id))
    .filter((entity): entity is Entity => entity !== undefined)
    .map((entity) => Object.freeze({
      id: entity.id,
      label: entity.label,
      type: entity.type,
      priority: labelPriority(entity, selectedEntityId),
    }))
    .sort((left, right) => (
      left.priority - right.priority
      || compareStrings(left.label, right.label)
      || compareStrings(left.id, right.id)
    ));
  return Object.freeze(labels);
}

function createForcedLabelIds(
  labels: readonly GalaxyLabel[],
  selectedEntityId: string | undefined,
): readonly string[] {
  return Object.freeze(labels
    .filter((label) => (
      label.id === selectedEntityId
      || label.type === 'repository'
      || label.type === 'domain'
    ))
    .map((label) => label.id));
}

function addOneHopContext(
  destination: Set<string>,
  entityId: string | undefined,
  graph: ReturnType<typeof createGraph>,
): void {
  if (entityId === undefined || !graph.hasNode(entityId)) return;
  for (const id of getNeighborhood(graph, entityId, 1).nodeIds) destination.add(id);
}

/**
 * IDs of every entity that passes the user's structural scope and filters,
 * independent of camera-ratio zoom visibility. Semantic projections (Orbit
 * tiers) use this as their eligibility pool: `isVisibleAtRatio` hides `file`
 * entities at every ratio, which is right for the Galaxy canvas but would
 * starve tier-based projections of all code content.
 */
export function filterEligibleEntityIds(
  snapshot: SnapshotV2,
  state: ExplorerState,
): ReadonlySet<string> {
  const entities = [...snapshot.entities].sort((left, right) => compareStrings(left.id, right.id));
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const repositoryFilterDomainIds = new Set(
    state.filters.repositories.flatMap((id) => {
      const repository = entitiesById.get(id);
      return repository?.type === 'repository' && repository.domainId !== undefined
        ? [repository.domainId]
        : [];
    }),
  );
  const eligible = entities
    .filter((entity) => matchesFilters(entity, state, entitiesById, repositoryFilterDomainIds))
    .map((entity) => entity.id);
  return toImmutableReadonlySet(new Set(eligible));
}

export function materializeGalaxy(
  snapshot: SnapshotV2,
  state: ExplorerState,
  cameraRatio: number,
  graphInput?: ReturnType<typeof createGraph>,
  layoutsInput?: LayoutRegistry,
): GalaxyMaterialization {
  if (!Number.isFinite(cameraRatio) || cameraRatio <= 0) {
    throw new TypeError('cameraRatio must be a positive finite number');
  }

  const graph = graphInput ?? createGraph(snapshot);
  const registry = layoutsInput ?? new LayoutRegistry(snapshot.layouts, graph.nodes());
  const entities = [...snapshot.entities].sort((left, right) => compareStrings(left.id, right.id));
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const selectedEntity = state.selectedEntityId === undefined
    ? undefined
    : entitiesById.get(state.selectedEntityId);
  const focusActive = selectedEntity !== undefined && state.focusDepth !== 1;
  const repositoryFilterDomainIds = new Set(
    state.filters.repositories.flatMap((id) => {
      const repository = entitiesById.get(id);
      return repository?.type === 'repository' && repository.domainId !== undefined
        ? [repository.domainId]
        : [];
    }),
  );

  const candidates = focusActive
    ? [...getNeighborhood(graph, selectedEntity.id, state.focusDepth).nodeIds]
    : entities.filter((entity) => isVisibleAtRatio(entity, cameraRatio)).map((entity) => entity.id);
  const visible = new Set<string>();
  for (const id of candidates) {
    const entity = entitiesById.get(id);
    if (entity !== undefined
      && matchesFilters(entity, state, entitiesById, repositoryFilterDomainIds)) {
      visible.add(id);
    }
  }

  addOneHopContext(visible, selectedEntity?.id, graph);
  addOneHopContext(visible, state.temporaryRevealEntityId, graph);

  const visibleIds = toImmutableReadonlySet(visible);
  const labels = createLabels(visibleIds, selectedEntity?.id, entitiesById);
  const breadcrumb = createBreadcrumb(selectedEntity, entities, entitiesById);
  return Object.freeze({
    visibleIds,
    labelIds: toImmutableReadonlySet(labels.map((label) => label.id)),
    forcedLabelIds: createForcedLabelIds(labels, selectedEntity?.id),
    labels,
    layout: registry.getLayout('galaxy'),
    breadcrumb,
    focusActive,
    cameraRatio,
  });
}
