import type { Entity, LayoutName, Point, Relationship } from './contracts';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareEntity(left: Entity, right: Entity): number {
  return compareText(left.domainId ?? '', right.domainId ?? '')
    || compareText(left.repositoryId ?? '', right.repositoryId ?? '')
    || compareText(left.type, right.type)
    || compareText(left.timestamp ?? '', right.timestamp ?? '')
    || compareText(left.label, right.label)
    || compareText(left.id, right.id);
}

function roundCoordinate(value: number): number {
  const rounded = Number(value.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sortedMap(points: Map<string, Point>, ids: readonly string[]): Record<string, Point> {
  return Object.fromEntries(ids.map((id) => {
    const point = points.get(id);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new Error(`layout has no finite point for ${id}`);
    }
    return [id, { x: roundCoordinate(point.x), y: roundCoordinate(point.y) }];
  }));
}

function domainAngle(domain: Entity, fallbackIndex: number, domainCount: number): number {
  const label = domain.label.toLocaleLowerCase('en-US');
  if (label.includes('ghost') || label.includes('glc')) return -Math.PI / 2;
  if (label.includes('trading')) return 0;
  if (label.includes('ai') || label.includes('memory')) return Math.PI / 2;
  if (label.includes('product')) return Math.PI;
  return -Math.PI / 2 + (2 * Math.PI * fallbackIndex) / Math.max(domainCount, 1);
}

function entityDomainId(entity: Entity, entitiesById: ReadonlyMap<string, Entity>): string | undefined {
  if (entity.type === 'domain') return entity.id;
  if (entity.domainId !== undefined) return entity.domainId;
  if (entity.repositoryId === undefined) return undefined;
  return entitiesById.get(entity.repositoryId)?.domainId;
}

function computeGalaxy(entities: readonly Entity[]): Map<string, Point> {
  const points = new Map<string, Point>();
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const owners = entities.filter((entity) => entity.type === 'owner').sort(compareEntity);
  owners.forEach((owner, index) => {
    points.set(owner.id, index === 0 ? { x: 0, y: 0 } : {
      x: 70 * Math.cos(index * GOLDEN_ANGLE),
      y: 70 * Math.sin(index * GOLDEN_ANGLE),
    });
  });

  const domains = entities.filter((entity) => entity.type === 'domain').sort(compareEntity);
  domains.forEach((domain, index) => {
    const angle = domainAngle(domain, index, domains.length);
    points.set(domain.id, { x: 520 * Math.cos(angle), y: 520 * Math.sin(angle) });
  });

  const repositories = entities.filter((entity) => entity.type === 'repository');
  for (const domain of domains) {
    const domainPoint = points.get(domain.id)!;
    const children = repositories.filter((repository) => repository.domainId === domain.id).sort(compareEntity);
    children.forEach((repository, index) => {
      const baseAngle = Math.atan2(domainPoint.y, domainPoint.x);
      const spread = children.length <= 1 ? 0 : (index - (children.length - 1) / 2) * 0.82;
      const angle = baseAngle + spread;
      points.set(repository.id, {
        x: domainPoint.x + 150 * Math.cos(angle),
        y: domainPoint.y + 150 * Math.sin(angle),
      });
    });
  }

  const unplacedRepositories = repositories.filter((repository) => !points.has(repository.id)).sort(compareEntity);
  unplacedRepositories.forEach((repository, index) => {
    const angle = index * GOLDEN_ANGLE;
    points.set(repository.id, { x: 380 * Math.cos(angle), y: 380 * Math.sin(angle) });
  });

  for (const repository of repositories.sort(compareEntity)) {
    const repositoryPoint = points.get(repository.id)!;
    const children = entities
      .filter((entity) => entity.repositoryId === repository.id && entity.id !== repository.id)
      .sort(compareEntity);
    children.forEach((child, index) => {
      const angle = index * GOLDEN_ANGLE;
      const radius = 82 + 27 * Math.sqrt(index);
      points.set(child.id, {
        x: repositoryPoint.x + radius * Math.cos(angle),
        y: repositoryPoint.y + radius * Math.sin(angle),
      });
    });
  }

  const remaining = entities.filter((entity) => !points.has(entity.id)).sort(compareEntity);
  remaining.forEach((entity, index) => {
    const domainId = entityDomainId(entity, entitiesById);
    const anchor = domainId === undefined ? undefined : points.get(domainId);
    const angle = index * GOLDEN_ANGLE;
    const radius = 210 + 30 * Math.sqrt(index);
    points.set(entity.id, {
      x: (anchor?.x ?? 0) + radius * Math.cos(angle),
      y: (anchor?.y ?? 0) + radius * Math.sin(angle),
    });
  });
  return points;
}

function computeBlueprint(entities: readonly Entity[]): Map<string, Point> {
  const points = new Map<string, Point>();
  const owners = entities.filter((entity) => entity.type === 'owner').sort(compareEntity);
  owners.forEach((owner, index) => points.set(owner.id, index === 0
    ? { x: 0, y: 0 }
    : { x: 0, y: index * 72 }));
  const domains = entities.filter((entity) => entity.type === 'domain').sort(compareEntity);
  const systemPositions = new Map<string, Point>();
  for (const [index, domain] of domains.entries()) {
    const label = domain.label.toLocaleLowerCase('en-US');
    const point = label.includes('ghost') || label.includes('glc')
      ? { x: -560, y: -300 }
      : label.includes('trading')
        ? { x: 560, y: -300 }
        : label.includes('ai') || label.includes('memory')
          ? { x: -560, y: 300 }
          : label.includes('product')
            ? { x: 560, y: 300 }
            : { x: (index % 2 === 0 ? -1 : 1) * 560, y: (index < 2 ? -1 : 1) * 300 };
    points.set(domain.id, point);
    systemPositions.set(domain.id, point);
  }
  const repositories = entities.filter((entity) => entity.type === 'repository').sort(compareEntity);
  for (const domain of domains) {
    const domainPoint = systemPositions.get(domain.id)!;
    const children = repositories.filter((repository) => repository.domainId === domain.id);
    children.forEach((repository, index) => {
      const tangentX = domainPoint.y === 0 ? 0 : -Math.sign(domainPoint.y);
      const tangentY = domainPoint.x === 0 ? 0 : Math.sign(domainPoint.x);
      const offset = (index - (children.length - 1) / 2) * 105;
      points.set(repository.id, {
        x: domainPoint.x * 0.64 + tangentX * offset,
        y: domainPoint.y * 0.64 + tangentY * offset,
      });
    });
  }
  for (const repository of repositories) {
    if (!points.has(repository.id)) points.set(repository.id, { x: 0, y: 420 });
    const repositoryPoint = points.get(repository.id)!;
    const outward = Math.atan2(repositoryPoint.y, repositoryPoint.x);
    const children = entities
      .filter((entity) => entity.repositoryId === repository.id && entity.id !== repository.id)
      .sort(compareEntity);
    children.forEach((child, index) => {
      const lane = Math.floor(index / 4);
      const spread = (index % 4 - 1.5) * 54;
      const radius = 130 + lane * 58;
      points.set(child.id, {
        x: repositoryPoint.x + radius * Math.cos(outward) - spread * Math.sin(outward),
        y: repositoryPoint.y + radius * Math.sin(outward) + spread * Math.cos(outward),
      });
    });
  }
  const remaining = entities.filter((entity) => !points.has(entity.id)).sort(compareEntity);
  remaining.forEach((entity, index) => {
    const angle = index * GOLDEN_ANGLE;
    points.set(entity.id, { x: 210 * Math.cos(angle), y: 210 * Math.sin(angle) });
  });
  return points;
}

function computeChronicle(entities: readonly Entity[]): Map<string, Point> {
  const points = new Map<string, Point>();
  const temporal = entities
    .filter((entity) => !['owner', 'domain', 'repository'].includes(entity.type) && entity.timestamp !== undefined)
    .map((entity) => ({ entity, timestamp: Date.parse(entity.timestamp!) }))
    .filter((item) => Number.isFinite(item.timestamp));
  const timestamps = temporal.map((item) => item.timestamp);
  const minimum = timestamps.length ? Math.min(...timestamps) : 0;
  const maximum = timestamps.length ? Math.max(...timestamps) : 0;
  const temporalX = new Map(temporal.map(({ entity, timestamp }) => [
    entity.id,
    minimum === maximum ? 0 : -700 + ((timestamp - minimum) / (maximum - minimum)) * 1400,
  ]));

  const domains = entities.filter((entity) => entity.type === 'domain').sort(compareEntity);
  const repositories = entities.filter((entity) => entity.type === 'repository');
  const orderedRepositories = domains.flatMap((domain) => (
    repositories.filter((repository) => repository.domainId === domain.id).sort(compareEntity)
  ));
  const assignedRepositories = new Set(orderedRepositories.map((repository) => repository.id));
  orderedRepositories.push(...repositories.filter((repository) => !assignedRepositories.has(repository.id)).sort(compareEntity));
  const laneByRepository = new Map(orderedRepositories.map((repository, index) => [
    repository.id,
    (index - (orderedRepositories.length - 1) / 2) * 96,
  ]));

  const repositoryX = new Map<string, number>();
  for (const repository of orderedRepositories) {
    const childXs = entities
      .filter((entity) => entity.repositoryId === repository.id)
      .map((entity) => temporalX.get(entity.id))
      .filter((value): value is number => value !== undefined);
    repositoryX.set(repository.id, childXs.length
      ? childXs.reduce((sum, value) => sum + value, 0) / childXs.length
      : 0);
    points.set(repository.id, { x: repositoryX.get(repository.id)!, y: laneByRepository.get(repository.id)! });
  }

  for (const entity of entities.filter((item) => !['owner', 'domain', 'repository'].includes(item.type)).sort(compareEntity)) {
    const lane = entity.repositoryId ? laneByRepository.get(entity.repositoryId) : undefined;
    const anchorX = entity.repositoryId ? repositoryX.get(entity.repositoryId) : undefined;
    points.set(entity.id, {
      x: temporalX.get(entity.id) ?? anchorX ?? 0,
      y: lane ?? 0,
    });
  }

  for (const domain of domains) {
    const laneValues = orderedRepositories
      .filter((repository) => repository.domainId === domain.id)
      .map((repository) => laneByRepository.get(repository.id)!);
    points.set(domain.id, {
      x: -820,
      y: laneValues.length ? laneValues.reduce((sum, value) => sum + value, 0) / laneValues.length : 0,
    });
  }
  const owners = entities.filter((entity) => entity.type === 'owner').sort(compareEntity);
  owners.forEach((owner, index) => points.set(owner.id, { x: -980, y: index * 96 }));
  return points;
}

export function computeLayoutMaps(
  entities: readonly Entity[],
  relationships: readonly Relationship[],
): Record<LayoutName, Record<string, Point>> {
  const ids = entities.map((entity) => entity.id).sort(compareText);
  if (new Set(ids).size !== ids.length) throw new Error('cannot layout duplicate entity ids');
  const idSet = new Set(ids);
  for (const relationship of relationships) {
    if (!idSet.has(relationship.source) || !idSet.has(relationship.target)) {
      throw new Error(`relationship ${relationship.id} has a missing endpoint`);
    }
  }
  return {
    galaxy: sortedMap(computeGalaxy(entities), ids),
    blueprint: sortedMap(computeBlueprint(entities), ids),
    chronicle: sortedMap(computeChronicle(entities), ids),
  };
}
