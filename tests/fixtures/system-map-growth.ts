import type { Entity, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { deriveOpaqueId } from '../../src/shared/safety';

function cloneBatch(base: SnapshotV2, batch: number): { entities: Entity[]; relationships: Relationship[]; idMap: Map<string, string> } {
  const sourceEntities = base.entities.filter((entity) => entity.type !== 'owner');
  const idMap = new Map(sourceEntities.map((entity, index) => [
    entity.id,
    deriveOpaqueId(entity.type, `growth${batch}entity${index}`),
  ]));
  const entities = sourceEntities.map((entity, index): Entity => {
    const clone: Entity = {
      ...entity,
      id: idMap.get(entity.id)!,
      label: `${entity.label} · ${batch}`,
      sourceRef: deriveOpaqueId('source', `growth${batch}source${index}`),
    };
    if (entity.domainId !== undefined) clone.domainId = idMap.get(entity.domainId);
    else delete clone.domainId;
    if (entity.repositoryId !== undefined) clone.repositoryId = idMap.get(entity.repositoryId);
    else delete clone.repositoryId;
    delete clone.evidenceRefs;
    return clone;
  });
  const relationships = base.relationships
    .filter((relationship) => idMap.has(relationship.source) && idMap.has(relationship.target))
    .map((relationship, index) => ({
      ...relationship,
      id: deriveOpaqueId('relationship', `growth${batch}relationship${index}`),
      source: idMap.get(relationship.source)!,
      target: idMap.get(relationship.target)!,
      sourceRef: deriveOpaqueId('source', `growth${batch}relationship${index}`),
    }));
  return { entities, relationships, idMap };
}

export function createSystemMapGrowthSnapshot(base: SnapshotV2, multiplier = 5): SnapshotV2 {
  if (!Number.isInteger(multiplier) || multiplier < 1) throw new TypeError('multiplier must be a positive integer');
  const batches = Array.from({ length: multiplier - 1 }, (_, index) => cloneBatch(base, index + 1));
  const layouts = Object.fromEntries(Object.entries(base.layouts).map(([name, layout]) => {
    const expanded: Record<string, { x: number; y: number }> = { ...layout };
    batches.forEach((batch, batchIndex) => {
      for (const [sourceId, clonedId] of batch.idMap) {
        const point = layout[sourceId];
        if (point !== undefined) expanded[clonedId] = { x: point.x + (batchIndex + 1) * 80, y: point.y + (batchIndex + 1) * 55 };
      }
    });
    return [name, expanded];
  })) as SnapshotV2['layouts'];
  return {
    ...base,
    layouts,
    entities: [...base.entities, ...batches.flatMap((batch) => batch.entities)],
    relationships: [...base.relationships, ...batches.flatMap((batch) => batch.relationships)],
  };
}
