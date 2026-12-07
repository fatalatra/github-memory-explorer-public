import {
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type { ExplorerStore } from '../app/explorer-store';
import type { SystemMapModel, SystemMapNode } from './system-map-model';
import type { SystemMapDetailLevel, SystemMapLayout } from './system-map-layout';
import styles from './SystemMapDiagram.module.css';

export interface SystemMapDiagramProps {
  readonly model: SystemMapModel;
  readonly layout: SystemMapLayout;
  readonly detailLevel: SystemMapDetailLevel;
  readonly store: ExplorerStore;
}

const CANVAS_W = 1000;
const CANVAS_H = 660;

function nodeStyle(node: { x: number; y: number; width: number; height: number }, color: string): CSSProperties {
  // Percent of the fixed 1000×660 plane so HTML cards stay locked to the SVG viewBox.
  return {
    left: `${((node.x - node.width / 2) / CANVAS_W) * 100}%`,
    top: `${((node.y - node.height / 2) / CANVAS_H) * 100}%`,
    width: `${(node.width / CANVAS_W) * 100}%`,
    height: `${(node.height / CANVAS_H) * 100}%`,
    '--system-branch-color': color,
  } as CSSProperties;
}

function onNodeKeyDown(event: KeyboardEvent<HTMLButtonElement>, onActivate: () => void): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  onActivate();
}

function countChildren(model: SystemMapModel, repositoryId: string): number {
  return model.nodes.filter((node) => node.entity.repositoryId === repositoryId).length;
}

function sectorColor(model: SystemMapModel, sectorId: string | undefined): string {
  return model.sectors.find((sector) => sector.id === sectorId)?.color ?? '#7f8ca0';
}

export function shouldRenderSystemMapRelationship(
  detailLevel: SystemMapDetailLevel,
  sourceKind: SystemMapNode['kind'],
  targetKind: SystemMapNode['kind'],
): boolean {
  if (detailLevel === 'details') return true;
  if (detailLevel === 'overview') {
    return (sourceKind === 'core' || sourceKind === 'sector')
      && (targetKind === 'core' || targetKind === 'sector');
  }
  return sourceKind !== 'entity' && targetKind !== 'entity';
}

// Orthogonal cable path: from sector card to core
function orthogonalCable(
  fromX: number, fromY: number,
  toX: number, toY: number,
): string {
  const midX = (fromX + toX) / 2;
  return `M ${fromX} ${fromY} L ${midX} ${fromY} L ${midX} ${toY} L ${toX} ${toY}`;
}

function NodeCard({
  node,
  model,
  layout,
  detailLevel,
  store,
  hoveredEntityId,
  onHoverEntity,
}: {
  readonly node: SystemMapNode;
  readonly model: SystemMapModel;
  readonly layout: SystemMapLayout;
  readonly detailLevel: SystemMapDetailLevel;
  readonly store: ExplorerStore;
  readonly hoveredEntityId?: string;
  readonly onHoverEntity: (entityId: string | undefined) => void;
}): ReactElement {
  const color = sectorColor(model, node.sectorId);
  const childCount = node.kind === 'repository' ? countChildren(model, node.id) : 0;
  const typeLabel = node.kind === 'core' ? 'owner' : node.kind === 'sector' ? 'domain' : node.kind;
  const label = node.kind === 'core'
    ? `Memory core, ${model.counts.entities} entities, ${model.counts.relationships} relationships`
    : node.kind === 'sector'
      ? `${node.entity.label} domain, ${model.sectors.find((sector) => sector.id === node.id)?.repositoryIds.length ?? 0} repositories`
      : `${node.entity.label} ${typeLabel}, ${childCount} linked entities`;
  const className = [
    styles.node,
    node.kind === 'core' ? styles.core : '',
    node.kind === 'sector' ? styles.sector : '',
    node.kind === 'repository' ? styles.repository : '',
    node.kind === 'entity' ? styles.entity : '',
  ].filter(Boolean).join(' ');
  const activate = () => {
    // Drill: domain expands repos on the map; repository opens Orbit scoped to it.
    if (node.kind === 'core') {
      store.setStructuralScope(undefined);
      store.select(node.entity.id);
      return;
    }
    if (node.kind === 'sector') {
      store.setStructuralScope({ kind: 'domain', id: node.entity.id });
      store.select(node.entity.id);
      return;
    }
    if (node.kind === 'repository') {
      store.setStructuralScope({ kind: 'repository', id: node.entity.id });
      store.select(node.entity.id);
      store.setMode('galaxy');
      return;
    }
    store.select(node.entity.id);
  };
  const hovered = hoveredEntityId === node.entity.id;
  return (
    <button
      type="button"
      className={className}
      style={nodeStyle(layout.nodeById[node.id]!, color)}
      data-system-node-id={node.id}
      data-system-node-type={typeLabel}
      data-system-visible={node.visible ? 'true' : 'false'}
      data-system-node-prioritized={node.prioritized || hovered || undefined}
      data-system-node-pinned={node.pinned || undefined}
      data-selected={node.selected || undefined}
      data-hovered={hovered || undefined}
      aria-pressed={node.selected}
      aria-label={label}
      onClick={activate}
      onKeyDown={(event) => onNodeKeyDown(event, activate)}
      onPointerEnter={() => onHoverEntity(node.entity.id)}
      onPointerLeave={() => onHoverEntity(undefined)}
    >
      <span className={styles.nodeTitle}><span className={styles.beacon} aria-hidden="true" />{node.kind === 'core' ? 'Memory core' : node.entity.label}</span>
      {node.kind === 'core' ? (
        <span className={styles.nodeMeta}>{node.entity.label} · {model.counts.entities} entities · {model.counts.relationships} relationships</span>
      ) : node.kind === 'sector' ? (
        <span className={styles.nodeMeta}>{model.sectors.find((sector) => sector.id === node.id)?.repositoryIds.length ?? 0} repositories · {model.sectors.find((sector) => sector.id === node.id)?.relationshipCount ?? 0} links</span>
      ) : node.kind === 'repository' ? (
        <span className={styles.nodeMeta}>{childCount} linked entities · {node.entity.state ?? node.entity.confidence}</span>
      ) : (
        <span className={styles.nodeMeta}>{node.entity.type} · {node.metadata[0] ?? node.entity.confidence}</span>
      )}
      {detailLevel === 'details' && node.metadata.length > 0 ? (
        <span className={styles.nodeEvidence}>{node.metadata.slice(0, 2).join(' · ')}</span>
      ) : null}
    </button>
  );
}

export function SystemMapDiagram({ model, layout, detailLevel, store }: SystemMapDiagramProps): ReactElement {
  const [hoveredEntityId, setHoveredEntityId] = useState<string | undefined>(undefined);
  const nodesById = new Map(model.nodes.map((node) => [node.id, node]));
  const focusedNode = model.nodes.find((node) => node.selected)
    ?? (hoveredEntityId === undefined ? undefined : model.nodes.find((node) => node.id === hoveredEntityId));
  const coreNode = layout.nodeById[model.core.id];
  const coreX = coreNode?.x ?? CANVAS_W / 2;
  const coreY = coreNode?.y ?? CANVAS_H / 2;

  // Layout decides which sectors/repos exist; overview hides repos, focus hides other domains.
  const laidOutSectorIds = new Set(
    model.sectors.filter((sector) => layout.nodeById[sector.id] !== undefined).map((sector) => sector.id),
  );
  const focusMode = laidOutSectorIds.size === 1;
  const visibleNodes = model.nodes.filter((node) => {
    if (layout.nodeById[node.id] === undefined) return false;
    if (node.kind === 'core') return true;
    if (node.kind === 'sector') return laidOutSectorIds.has(node.id);
    if (detailLevel === 'overview') return false;
    if (detailLevel === 'branches') return node.kind === 'repository';
    return true;
  });
  const visibleSectors = model.sectors.filter((sector) => laidOutSectorIds.has(sector.id));

  return (
    <div
      className={styles.root}
      data-system-map-diagram="true"
      data-system-map-detail={detailLevel}
      data-system-map-focus={focusMode ? 'domain' : 'overview'}
      aria-label="System Map relationship topology"
    >
      <div className={styles.hud}>
        <span>
          {focusMode
            ? `${visibleSectors[0]?.label ?? 'Domain'} · ${visibleNodes.filter((n) => n.kind === 'repository').length} repositories`
            : `${model.sectors.length} sectors · ${model.counts.entities} entities · ${model.counts.relationships} relationships`}
        </span>
        <span>{detailLevel === 'overview' ? 'Overview' : detailLevel === 'branches' ? 'Repositories' : 'Details'}</span>
      </div>
      <div className={styles.liveRegion} aria-live="polite">
        {focusedNode === undefined
          ? `${detailLevel} detail level · ${model.counts.entities} entities · ${model.counts.relationships} relationships`
          : `${focusedNode.entity.label} selected · ${detailLevel} detail level`}
      </div>

      {/* Single centered 1000×660 plane: SVG + HTML share one aspect box */}
      <div className={styles.canvas}>
        <div className={styles.world} data-system-map-world="true">
        <svg
          className={styles.infrastructure}
          viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <defs>
            <pattern id="grid-pattern" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1a1f28" strokeWidth="0.5"/>
            </pattern>
            {model.sectors.map((sector) => (
              <marker
                key={`marker-${sector.id}`}
                id={`arrow-${sector.id}`}
                viewBox="0 0 10 10"
                refX="8" refY="5"
                markerWidth="6" markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill={sector.color} />
              </marker>
            ))}
          </defs>

          {/* Technical grid background */}
          <rect x="0" y="0" width={CANVAS_W} height={CANVAS_H} fill="url(#grid-pattern)" />

          {/* Registration marks at corners */}
          <g className={styles.registration}>
            <path d="M 20 40 L 20 20 L 40 20" fill="none" stroke="#2a3340" strokeWidth="1.5"/>
            <path d={`M ${CANVAS_W - 40} 20 L ${CANVAS_W - 20} 20 L ${CANVAS_W - 20} 40`} fill="none" stroke="#2a3340" strokeWidth="1.5"/>
            <path d={`M 20 ${CANVAS_H - 40} L 20 ${CANVAS_H - 20} L 40 ${CANVAS_H - 20}`} fill="none" stroke="#2a3340" strokeWidth="1.5"/>
            <path d={`M ${CANVAS_W - 40} ${CANVAS_H - 20} L ${CANVAS_W - 20} ${CANVAS_H - 20} L ${CANVAS_W - 20} ${CANVAS_H - 40}`} fill="none" stroke="#2a3340" strokeWidth="1.5"/>
          </g>

          {/* Orthogonal cables from each visible sector to core */}
          <g className={styles.cables} data-system-cables="true">
            {visibleSectors.map((sector) => {
              const target = layout.nodeById[sector.id]
                ?? (sector.domainEntityId === undefined ? undefined : layout.nodeById[sector.domainEntityId]);
              if (target === undefined) return null;
              const cablePath = orthogonalCable(target.x, target.y, coreX, coreY);
              return (
                <g key={`cable-${sector.id}`}>
                  <path d={cablePath} fill="none" stroke={sector.color} strokeWidth="2" opacity="0.6" />
                  <circle cx={target.x} cy={target.y} r="3" fill={sector.color} opacity="0.8" />
                  <circle cx={coreX} cy={coreY} r="3" fill={sector.color} opacity="0.8" />
                </g>
              );
            })}
          </g>

          {/* Relationship cables in details mode */}
          {detailLevel === 'details' && model.relationships.map((rel) => {
            const source = nodesById.get(rel.source);
            const target = nodesById.get(rel.target);
            if (source === undefined || target === undefined || !source.visible || !target.visible
              || !shouldRenderSystemMapRelationship(detailLevel, source.kind, target.kind)) return null;
            const sourcePos = layout.nodeById[source.id];
            const targetPos = layout.nodeById[target.id];
            if (sourcePos === undefined || targetPos === undefined) return null;
            const path = orthogonalCable(sourcePos.x, sourcePos.y, targetPos.x, targetPos.y);
            return <path key={rel.id} d={path} fill="none" stroke={sectorColor(model, source.sectorId)} strokeWidth="1" opacity="0.3" />;
          })}
        </svg>

        {/* HTML node layer overlays SVG at same coordinate space */}
        <div className={styles.nodes}>
          {visibleNodes.map((node) => {
            if (layout.nodeById[node.id] === undefined) return null;
            return (
              <NodeCard
                key={node.id}
                node={node}
                model={model}
                layout={layout}
                detailLevel={detailLevel}
                store={store}
                hoveredEntityId={hoveredEntityId}
                onHoverEntity={setHoveredEntityId}
              />
            );
          })}
        </div>
        </div>
      </div>

      <div className={styles.caption}>Live system topology</div>
    </div>
  );
}
