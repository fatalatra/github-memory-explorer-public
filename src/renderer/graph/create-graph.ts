import Graph from 'graphology';
import type {
  Entity,
  EntityType,
  Point,
  Relationship,
  SnapshotV2,
} from '../../shared/contracts';
import {
  resolveEntityBranchColor,
  resolveRelationshipBranchColor,
} from './mode-visual-language';

export interface MemoryNodeAttributes extends Entity, Point {
  size: number;
  color: string;
}

export interface MemoryEdgeAttributes extends Relationship {
  size: number;
  color: string;
}

export type MemoryGraph = Graph<MemoryNodeAttributes, MemoryEdgeAttributes>;

function compareId(left: { id: string }, right: { id: string }): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function nodeSize(entity: Entity): number {
  // Dense Instrument / Cosmograph: small graph-space discs; screen cap in Sigma.
  const metric = Math.max(0, entity.sizeMetric ?? 1);
  const base = entity.type === 'owner'
    ? 5.5
    : entity.type === 'domain'
      ? 4.4
      : entity.type === 'repository'
        ? 2.8
        : 1.6;
  return Math.min(8, base + Math.log2(metric + 1) * 0.35);
}

function requireGalaxyPoint(snapshot: SnapshotV2, id: string): Point {
  const point = snapshot.layouts?.galaxy?.[id];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError(`galaxy layout has no finite point for entity ${id}`);
  }
  return point;
}

function copyEvidenceRefs(entity: Entity): string[] | undefined {
  if (entity.evidenceRefs === undefined) return undefined;
  return Object.freeze([...entity.evidenceRefs]) as unknown as string[];
}

export function createGraph(snapshot: SnapshotV2): MemoryGraph {
  const graph = new Graph<MemoryNodeAttributes, MemoryEdgeAttributes>({
    type: 'directed',
    multi: true,
    allowSelfLoops: false,
  });
  const entityIds = new Set<string>();
  const entitiesById = new Map(snapshot.entities.map((entity) => [entity.id, entity]));

  for (const entity of [...snapshot.entities].sort(compareId)) {
    if (entityIds.has(entity.id)) throw new TypeError(`duplicate entity id ${entity.id}`);
    entityIds.add(entity.id);
    const point = requireGalaxyPoint(snapshot, entity.id);
    graph.addNode(entity.id, {
      ...entity,
      evidenceRefs: copyEvidenceRefs(entity),
      x: point.x,
      y: point.y,
      size: nodeSize(entity),
      color: resolveEntityBranchColor(entity, entitiesById),
    });
  }

  const relationshipIds = new Set<string>();
  for (const relationship of [...snapshot.relationships].sort(compareId)) {
    if (relationshipIds.has(relationship.id)) {
      throw new TypeError(`duplicate relationship id ${relationship.id}`);
    }
    relationshipIds.add(relationship.id);
    if (!entityIds.has(relationship.source) || !entityIds.has(relationship.target)) {
      throw new TypeError(`relationship ${relationship.id} has a missing endpoint`);
    }
    if (relationship.source === relationship.target) {
      throw new TypeError(`relationship ${relationship.id} has a self-loop`);
    }
    graph.addDirectedEdgeWithKey(relationship.id, relationship.source, relationship.target, {
      ...relationship,
      size: relationship.confidence === 'confirmed' ? 0.45 : 0.28,
      color: resolveRelationshipBranchColor(relationship, entitiesById),
    });
  }

  return graph;
}
