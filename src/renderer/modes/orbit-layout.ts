import type { Entity, Point, SnapshotV2 } from '../../shared/contracts';

export const ORBIT_CORE: Readonly<Point> = Object.freeze({ x: 0, y: 0 });

const MINIMUM_RING_RADIUS = 560;
const RING_RADIUS_PER_PLANET = 72;
const FAN_HALF_ANGLE = Math.PI / 3.2;
const FAN_ROW_WIDTH = 9;
const FAN_BASE_RADIUS = 150;
const FAN_ROW_GAP = 86;

export interface OrbitCommunityChild {
  readonly id: string;
  readonly rank: number;
}

export interface OrbitCommunity {
  readonly core: Readonly<Point>;
  readonly planetId: string;
  readonly planet: Readonly<Point>;
  readonly children: readonly OrbitCommunityChild[];
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezePoint(point: Point): Readonly<Point> {
  return Object.freeze({ x: point.x, y: point.y });
}

function freezePositions(positions: Record<string, Point>): Readonly<Record<string, Readonly<Point>>> {
  return Object.freeze(Object.fromEntries(
    Object.entries(positions).map(([id, point]) => [id, freezePoint(point)]),
  ));
}

function angleFrom(core: Readonly<Point>, point: Readonly<Point>): number {
  return Math.atan2(point.y - core.y, point.x - core.x);
}

/**
 * Lays a community out as local rays that point away from the core through its
 * own planet. The bounded angular fan keeps every child strictly outward while
 * rows prevent coincident children in larger communities.
 */
export function layoutOrbitCommunity(
  community: OrbitCommunity,
): Readonly<Record<string, Readonly<Point>>> {
  const positions: Record<string, Point> = {
    [community.planetId]: { x: community.planet.x, y: community.planet.y },
  };
  const outwardAngle = angleFrom(community.core, community.planet);
  const children = [...community.children].sort((left, right) => (
    left.rank - right.rank || compareIds(left.id, right.id)
  ));

  for (const [index, child] of children.entries()) {
    const row = Math.floor(index / FAN_ROW_WIDTH);
    const indexInRow = index % FAN_ROW_WIDTH;
    const rowCount = Math.min(FAN_ROW_WIDTH, children.length - row * FAN_ROW_WIDTH);
    const offset = rowCount <= 1
      ? 0
      : ((indexInRow / (rowCount - 1)) * 2 - 1) * FAN_HALF_ANGLE;
    const distance = FAN_BASE_RADIUS + row * FAN_ROW_GAP;
    positions[child.id] = {
      x: community.planet.x + Math.cos(outwardAngle + offset) * distance,
      y: community.planet.y + Math.sin(outwardAngle + offset) * distance,
    };
  }

  return freezePositions(positions);
}

function domainForEntity(
  entity: Entity,
  domainIds: ReadonlySet<string>,
  domainIdByRepository: ReadonlyMap<string, string>,
): string | undefined {
  if (entity.domainId !== undefined && domainIds.has(entity.domainId)) return entity.domainId;
  if (entity.repositoryId !== undefined) return domainIdByRepository.get(entity.repositoryId);
  return undefined;
}

function planetPosition(index: number, count: number): Point {
  const angle = -Math.PI / 2 + (Math.PI * 2 * index) / Math.max(1, count);
  const radius = Math.max(MINIMUM_RING_RADIUS, count * RING_RADIUS_PER_PLANET);
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/**
 * Computes the complete immutable Orbit layout from snapshot semantics. Domain
 * IDs, child IDs, and their ordinal ranks are sorted, so changing input order
 * never moves a stable entity.
 */
export function layoutOrbitSnapshot(
  snapshot: SnapshotV2,
): Readonly<Record<string, Readonly<Point>>> {
  const entities = [...snapshot.entities].sort((left, right) => compareIds(left.id, right.id));
  const domains = entities.filter((entity) => entity.type === 'domain');
  const domainIds = new Set(domains.map((domain) => domain.id));
  const domainIdByRepository = new Map(entities
    .filter((entity) => entity.type === 'repository' && entity.domainId !== undefined)
    .map((entity) => [entity.id, entity.domainId!]));
  const positions: Record<string, Point> = {};
  const owner = entities.find((entity) => entity.type === 'owner');
  if (owner !== undefined) positions[owner.id] = { ...ORBIT_CORE };

  if (domains.length === 0) {
    const nonOwner = entities.filter((entity) => entity.id !== owner?.id);
    for (const [index, entity] of nonOwner.entries()) positions[entity.id] = planetPosition(index, nonOwner.length);
    return freezePositions(positions);
  }

  const planetById = new Map<string, Point>();
  for (const [index, domain] of domains.entries()) {
    const planet = planetPosition(index, domains.length);
    planetById.set(domain.id, planet);
    positions[domain.id] = planet;
  }

  const childrenByPlanet = new Map(domains.map((domain) => [domain.id, [] as Entity[]]));
  const fallbackPlanetId = domains[0]!.id;
  for (const entity of entities) {
    if (entity.id === owner?.id || entity.type === 'domain') continue;
    const planetId = domainForEntity(entity, domainIds, domainIdByRepository) ?? fallbackPlanetId;
    childrenByPlanet.get(planetId)!.push(entity);
  }

  for (const domain of domains) {
    const children = childrenByPlanet.get(domain.id)!
      .sort((left, right) => compareIds(left.id, right.id))
      .map((entity, rank) => ({ id: entity.id, rank }));
    const communityPositions = layoutOrbitCommunity({
      core: ORBIT_CORE,
      planetId: domain.id,
      planet: planetById.get(domain.id)!,
      children,
    });
    for (const [id, point] of Object.entries(communityPositions)) positions[id] = { ...point };
  }

  return freezePositions(positions);
}
