import type { Entity, ExplorerState, Relationship, SnapshotV2 } from '../../shared/contracts';
import {
  resolveEntityBranchColor,
} from '../graph/mode-visual-language';
import { SYSTEM_MAP_OTHER_DOMAINS_ID, systemMapDomainSlot } from './system-map-domain-slots';

export type SystemMapNodeKind = 'core' | 'sector' | 'repository' | 'entity';

export interface SystemMapNode {
  readonly id: string;
  readonly kind: SystemMapNodeKind;
  readonly entity: Entity;
  readonly sectorId?: string;
  readonly repositoryId?: string;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly pinned: boolean;
  readonly prioritized: boolean;
  readonly visible: boolean;
  readonly metadata: readonly string[];
}

export interface SystemMapSector {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly domainEntityId?: string;
  readonly repositoryIds: readonly string[];
  readonly childEntityIds: readonly string[];
  readonly relationshipIds: readonly string[];
  readonly relationshipCount: number;
  readonly repositoryCount: number;
  readonly childEntityCount: number;
  readonly sourceSectorIds: readonly string[];
  readonly aggregate: boolean;
}

export interface SystemMapDiagnostics {
  readonly orphanEntityIds: readonly string[];
  readonly invalidRelationshipIds: readonly string[];
}

export interface SystemMapModel {
  readonly core: SystemMapNode;
  readonly sectors: readonly SystemMapSector[];
  readonly nodes: readonly SystemMapNode[];
  readonly relationships: readonly Relationship[];
  readonly counts: { readonly entities: number; readonly relationships: number };
  readonly diagnostics: SystemMapDiagnostics;
}

const ENTITY_KIND_ORDER: readonly Entity['type'][] = Object.freeze([
  'owner', 'domain', 'repository', 'module', 'artifact', 'file', 'commit', 'issue',
  'pullRequest', 'activityBucket',
]);

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function entityMetadata(entity: Entity): readonly string[] {
  return Object.freeze([
    entity.timestamp,
    entity.sha?.slice(0, 8),
    entity.path,
    entity.state,
    entity.confidence,
  ].filter((value): value is string => value !== undefined && value.length > 0));
}

function domainFor(
  entity: Entity,
  entitiesById: ReadonlyMap<string, Entity>,
): Entity | undefined {
  if (entity.type === 'domain') return entity;
  if (entity.domainId !== undefined) return entitiesById.get(entity.domainId);
  if (entity.repositoryId === undefined) return undefined;
  const repository = entitiesById.get(entity.repositoryId);
  return repository?.domainId === undefined ? undefined : entitiesById.get(repository.domainId);
}

function compareEntities(left: Entity, right: Entity): number {
  const kind = ENTITY_KIND_ORDER.indexOf(left.type) - ENTITY_KIND_ORDER.indexOf(right.type);
  return kind || compareStrings(left.label.toLocaleLowerCase('en-US'), right.label.toLocaleLowerCase('en-US'))
    || compareStrings(left.id, right.id);
}

function nodeKind(entity: Entity): SystemMapNodeKind {
  if (entity.type === 'owner') return 'core';
  if (entity.type === 'domain') return 'sector';
  if (entity.type === 'repository') return 'repository';
  return 'entity';
}

function createSector(
  domain: Entity | undefined,
  repositoryIds: readonly string[],
  childEntityIds: readonly string[],
  relationshipIds: readonly string[],
  entitiesById: ReadonlyMap<string, Entity>,
): SystemMapSector {
  const id = domain?.id ?? 'system:unassigned';
  const label = domain?.label ?? 'UNASSIGNED';
  return Object.freeze({
    id,
    label,
    color: domain === undefined ? '#7f8ca0' : resolveEntityBranchColor(domain, entitiesById),
    domainEntityId: domain?.id,
    repositoryIds: Object.freeze([...repositoryIds].sort(compareStrings)),
    childEntityIds: Object.freeze([...childEntityIds].sort(compareStrings)),
    relationshipIds: Object.freeze([...relationshipIds].sort(compareStrings)),
    relationshipCount: relationshipIds.length,
    repositoryCount: repositoryIds.length,
    childEntityCount: childEntityIds.length,
    sourceSectorIds: Object.freeze([id]),
    aggregate: false,
  });
}

function createOtherDomainsSector(sectors: readonly SystemMapSector[]): SystemMapSector {
  const repositoryIds = [...new Set(sectors.flatMap((sector) => sector.repositoryIds))].sort(compareStrings);
  const childEntityIds = [...new Set(sectors.flatMap((sector) => sector.childEntityIds))].sort(compareStrings);
  const relationshipIds = [...new Set(sectors.flatMap((sector) => sector.relationshipIds))].sort(compareStrings);
  const sourceSectorIds = [...new Set(sectors.flatMap((sector) => sector.sourceSectorIds))].sort(compareStrings);
  return Object.freeze({
    id: SYSTEM_MAP_OTHER_DOMAINS_ID,
    label: 'Other domains',
    color: '#7f8ca0',
    repositoryIds: Object.freeze(repositoryIds),
    childEntityIds: Object.freeze(childEntityIds),
    relationshipIds: Object.freeze(relationshipIds),
    relationshipCount: relationshipIds.length,
    repositoryCount: repositoryIds.length,
    childEntityCount: childEntityIds.length,
    sourceSectorIds: Object.freeze(sourceSectorIds),
    aggregate: true,
  });
}

function consolidateSectors(rawSectors: readonly SystemMapSector[]): readonly SystemMapSector[] {
  const canonical = new Map<string, SystemMapSector>();
  const other: SystemMapSector[] = [];
  for (const sector of [...rawSectors].sort((left, right) => compareStrings(left.id, right.id))) {
    const slot = systemMapDomainSlot(sector);
    if (slot === undefined) {
      other.push(sector);
    } else {
      const normalizedLabel = sector.label.toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, ' ').trim();
      const key = `${slot}\0${normalizedLabel}`;
      if (canonical.has(key)) other.push(sector);
      else canonical.set(key, sector);
    }
  }
  const sectors = [...canonical.values()].sort((left, right) => compareStrings(
    left.label.toLocaleLowerCase('en-US'), right.label.toLocaleLowerCase('en-US'),
  ));
  if (other.length > 0) sectors.push(createOtherDomainsSector(other));
  return Object.freeze(sectors);
}

export function createSystemMapModel(
  snapshot: SnapshotV2,
  state: Pick<ExplorerState, 'selectedEntityId' | 'hoveredEntityId' | 'savedPinIds' | 'temporaryRevealEntityId' | 'filters' | 'structuralScope'>,
): SystemMapModel {
  const entities = [...snapshot.entities].sort(compareEntities);
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const owner = entities.find((entity) => entity.type === 'owner');
  if (owner === undefined) throw new TypeError('System Map requires one owner entity');

  const sectorForEntity = new Map<string, string>();
  const repositoriesBySector = new Map<string, string[]>();
  const childrenBySector = new Map<string, string[]>();
  const domains = entities.filter((entity) => entity.type === 'domain');
  for (const domain of domains) {
    sectorForEntity.set(domain.id, domain.id);
    repositoriesBySector.set(domain.id, []);
    childrenBySector.set(domain.id, []);
  }
  for (const entity of entities) {
    if (entity.type === 'owner' || entity.type === 'domain') continue;
    const domain = domainFor(entity, entitiesById);
    const sectorId = domain?.id ?? 'system:unassigned';
    sectorForEntity.set(entity.id, sectorId);
    const destination = entity.type === 'repository' ? repositoriesBySector : childrenBySector;
    const ids = destination.get(sectorId) ?? [];
    ids.push(entity.id);
    destination.set(sectorId, ids);
  }
  const orphanEntityIds = entities
    .filter((entity) => entity.type !== 'owner' && !domainFor(entity, entitiesById))
    .map((entity) => entity.id)
    .sort(compareStrings);

  const validRelationships = snapshot.relationships
    .filter((relationship) => entitiesById.has(relationship.source) && entitiesById.has(relationship.target))
    .sort((left, right) => compareStrings(left.id, right.id));
  const invalidRelationshipIds = snapshot.relationships
    .filter((relationship) => !entitiesById.has(relationship.source) || !entitiesById.has(relationship.target))
    .map((relationship) => relationship.id)
    .sort(compareStrings);

  const relationshipIdsBySector = new Map<string, string[]>();
  for (const relationship of validRelationships) {
    const sourceSector = sectorForEntity.get(relationship.source);
    const targetSector = sectorForEntity.get(relationship.target);
    const sectors = new Set([sourceSector, targetSector].filter((id): id is string => id !== undefined));
    for (const sectorId of sectors) {
      const ids = relationshipIdsBySector.get(sectorId) ?? [];
      ids.push(relationship.id);
      relationshipIdsBySector.set(sectorId, ids);
    }
  }

  const sectorEntities = new Map<string, Entity | undefined>(domains.map((domain) => [domain.id, domain]));
  if (repositoriesBySector.has('system:unassigned') || childrenBySector.has('system:unassigned')) {
    sectorEntities.set('system:unassigned', undefined);
  }
  const rawSectors = [...sectorEntities.entries()]
    .sort(([, left], [, right]) => compareStrings(
      (left?.label ?? 'UNASSIGNED').toLocaleLowerCase('en-US'),
      (right?.label ?? 'UNASSIGNED').toLocaleLowerCase('en-US'),
    ))
    .map(([sectorId, domain]) => createSector(
      domain,
      repositoriesBySector.get(sectorId) ?? [],
      childrenBySector.get(sectorId) ?? [],
      relationshipIdsBySector.get(sectorId) ?? [],
      entitiesById,
    ));
  const sectors = consolidateSectors(rawSectors);

  const saved = new Set(state.savedPinIds);
  const repositoryFor = (entity: Entity): string | undefined => (
    entity.type === 'repository' ? entity.id : entity.repositoryId
  );
  const domainForId = (entity: Entity): string | undefined => domainFor(entity, entitiesById)?.id;
  const revealedEntities = [state.selectedEntityId, state.temporaryRevealEntityId]
    .map((id) => id === undefined ? undefined : entitiesById.get(id))
    .filter((entity): entity is Entity => entity !== undefined);
  const revealedRepositoryIds = new Set(revealedEntities
    .map(repositoryFor)
    .filter((id): id is string => id !== undefined));
  const revealedDomainIds = new Set(revealedEntities
    .map(domainForId)
    .filter((id): id is string => id !== undefined));
  const matchesScope = (entity: Entity): boolean => {
    const scope = state.structuralScope;
    if (scope === undefined || scope.kind === 'owner' || entity.type === 'owner') return true;
    if (entity.type === 'domain' && revealedDomainIds.has(entity.id)) return true;
    if (entity.type === 'repository' && revealedRepositoryIds.has(entity.id)) return true;
    if (scope.kind === 'domain') return entity.type === 'domain'
      ? entity.id === scope.id
      : domainForId(entity) === scope.id;
    const scopedRepository = entitiesById.get(scope.id);
    const scopedDomainId = scopedRepository === undefined ? undefined : domainForId(scopedRepository);
    if (entity.type === 'domain') return entity.id === scopedDomainId;
    return entity.type === 'repository'
      ? entity.id === scope.id
      : repositoryFor(entity) === scope.id;
  };
  const matchesFilters = (entity: Entity): boolean => {
    const filters = state.filters;
    if (entity.type === 'owner') return true;
    if (entity.type === 'domain') {
      if (revealedDomainIds.has(entity.id)) return true;
      if (filters.domains.length > 0) return filters.domains.includes(entity.id);
      if (filters.repositories.length > 0) return filters.repositories.some((repositoryId) => (
        domainForId(entitiesById.get(repositoryId) ?? entity) === entity.id
      ));
      return true;
    }
    if (entity.type === 'repository') {
      if (revealedRepositoryIds.has(entity.id)) return true;
      if (filters.repositories.length > 0) return filters.repositories.includes(entity.id);
      if (filters.domains.length > 0) return filters.domains.includes(domainForId(entity) ?? '');
      return true;
    }
    if (filters.domains.length > 0 && !filters.domains.includes(domainForId(entity) ?? '')) return false;
    if (filters.repositories.length > 0 && !filters.repositories.includes(repositoryFor(entity) ?? '')) return false;
    if (filters.types.length > 0 && !filters.types.includes(entity.type)) return false;
    if (filters.from !== undefined && (entity.timestamp === undefined || entity.timestamp < filters.from)) return false;
    if (filters.to !== undefined && (entity.timestamp === undefined || entity.timestamp > filters.to)) return false;
    return true;
  };
  const explicitlyRevealed = (entity: Entity): boolean => entity.id === state.selectedEntityId
    || entity.id === state.temporaryRevealEntityId;
  const collapsedSectorIds = new Set(sectors
    .filter((sector) => sector.aggregate)
    .flatMap((sector) => sector.sourceSectorIds));
  const nodes = entities
    .filter((entity) => entity.type === 'owner' || !collapsedSectorIds.has(sectorForEntity.get(entity.id) ?? ''))
    .map((entity): SystemMapNode => {
    const selected = entity.id === state.selectedEntityId;
    const hovered = entity.id === state.hoveredEntityId;
    const pinned = saved.has(entity.id);
    const prioritized = selected || hovered || pinned || entity.id === state.temporaryRevealEntityId
      || entity.type === 'owner' || entity.type === 'domain' || entity.type === 'repository';
    const visible = explicitlyRevealed(entity) || matchesScope(entity) && matchesFilters(entity);
    return Object.freeze({
      id: entity.id,
      kind: nodeKind(entity),
      entity,
      sectorId: entity.type === 'owner' ? undefined : sectorForEntity.get(entity.id),
      repositoryId: entity.repositoryId,
      selected,
      hovered,
      pinned,
      prioritized,
      visible,
      metadata: entityMetadata(entity),
    });
    });
  const core = nodes.find((node) => node.id === owner.id)!;
  return Object.freeze({
    core,
    sectors: Object.freeze(sectors),
    nodes: Object.freeze(nodes),
    relationships: Object.freeze(validRelationships),
    counts: Object.freeze({ entities: snapshot.entities.length, relationships: validRelationships.length }),
    diagnostics: Object.freeze({
      orphanEntityIds: Object.freeze(orphanEntityIds),
      invalidRelationshipIds: Object.freeze(invalidRelationshipIds),
    }),
  });
}
