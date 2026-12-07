import type { SemanticTier } from '../graph/semantic-lod';
import { orthogonalCable, type OrthogonalCable } from './system-map-cables';
import type { SystemMapLayout, SystemMapLayoutNode } from './system-map-layout';

export interface SystemMapSceneProjection {
  readonly tier: SemanticTier;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly labelIds: readonly string[];
}

export interface SystemMapSceneNode extends SystemMapLayoutNode {
  readonly label: string;
  readonly color: string;
  readonly selected: boolean;
  readonly hovered: boolean;
}

export interface SystemMapSceneEdge {
  readonly id: string;
  readonly cable: OrthogonalCable;
  readonly color: string;
  readonly structural: boolean;
}

export interface SystemMapHit {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The renderer uses this deliberately small index rather than DOM elements as
 * its source of pointer truth. It only contains cards accepted by the current
 * semantic projection.
 */
export class SystemMapHitIndex {
  readonly #hitsById: ReadonlyMap<string, SystemMapHit>;

  constructor(nodes: readonly SystemMapSceneNode[]) {
    this.#hitsById = new Map(nodes.map((node) => [node.id, Object.freeze({
      id: node.id,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    })]));
  }

  ids(): IterableIterator<string> {
    return this.#hitsById.keys();
  }

  hit(x: number, y: number): SystemMapHit | undefined {
    return [...this.#hitsById.values()].find((node) => (
      x >= node.x - node.width / 2
      && x <= node.x + node.width / 2
      && y >= node.y - node.height / 2
      && y <= node.y + node.height / 2
    ));
  }
}

export interface SystemMapScene {
  readonly tier: SemanticTier;
  readonly nodes: readonly SystemMapSceneNode[];
  readonly edges: readonly SystemMapSceneEdge[];
  readonly displayedNodeIds: readonly string[];
  readonly displayedEdgeIds: readonly string[];
  readonly labelIds: readonly string[];
  readonly hitIndex: SystemMapHitIndex;
}

export interface SystemMapSceneMetadata {
  readonly labelById?: Readonly<Record<string, string | undefined>>;
  readonly colorById?: Readonly<Record<string, string | undefined>>;
  readonly selectedId?: string;
  readonly hoveredId?: string;
  readonly edgeEndpointsById?: Readonly<Record<string, { readonly source: string; readonly target: string } | undefined>>;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function structuralEndpoints(
  edgeId: string,
  nodes: Readonly<Record<string, SystemMapLayoutNode>>,
): { readonly source: string; readonly target: string } | undefined {
  if (!edgeId.startsWith('bus:')) return undefined;
  const target = edgeId.slice('bus:'.length);
  const core = Object.values(nodes).find((node) => node.kind === 'core');
  return core === undefined || nodes[target] === undefined ? undefined : { source: core.id, target };
}

/**
 * Converts an immutable semantic projection into the exact objects that may be
 * painted and picked. No renderer is allowed to add a node outside this result.
 */
export function createSystemMapScene(
  projection: SystemMapSceneProjection,
  layout: SystemMapLayout,
  metadata: SystemMapSceneMetadata = {},
): SystemMapScene {
  const displayedNodeIds = Object.freeze([...new Set(projection.nodeIds)]
    .filter((id) => layout.nodeById[id] !== undefined)
    .sort(compareIds));
  const displayedNodeIdSet = new Set(displayedNodeIds);
  const labelIdSet = new Set(projection.labelIds);
  const nodes = Object.freeze(displayedNodeIds.map((id): SystemMapSceneNode => {
    const node = layout.nodeById[id]!;
    return Object.freeze({
      ...node,
      label: metadata.labelById?.[id] ?? id,
      color: metadata.colorById?.[id] ?? '#7f8ca0',
      selected: metadata.selectedId === id,
      hovered: metadata.hoveredId === id,
    });
  }));
  const edges = Object.freeze([...new Set(projection.edgeIds)]
    .sort(compareIds)
    .flatMap((id): SystemMapSceneEdge[] => {
      const endpoints = metadata.edgeEndpointsById?.[id] ?? structuralEndpoints(id, layout.nodeById);
      if (endpoints === undefined
        || !displayedNodeIdSet.has(endpoints.source)
        || !displayedNodeIdSet.has(endpoints.target)) return [];
      const source = layout.nodeById[endpoints.source];
      const target = layout.nodeById[endpoints.target];
      if (source === undefined || target === undefined) return [];
      return [Object.freeze({
        id,
        cable: orthogonalCable(source, target),
        color: metadata.colorById?.[endpoints.target] ?? '#7f8ca0',
        structural: id.startsWith('bus:'),
      })];
    }));

  return Object.freeze({
    tier: projection.tier,
    nodes,
    edges,
    displayedNodeIds,
    displayedEdgeIds: Object.freeze(edges.map((edge) => edge.id)),
    labelIds: Object.freeze(displayedNodeIds.filter((id) => labelIdSet.has(id))),
    hitIndex: new SystemMapHitIndex(nodes),
  });
}
