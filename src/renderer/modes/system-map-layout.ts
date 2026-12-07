import type { SystemMapModel, SystemMapNode, SystemMapNodeKind } from './system-map-model';

export type SystemMapDetailLevel = 'overview' | 'branches' | 'details';

export interface SystemMapLayoutNode {
  readonly id: string;
  readonly kind: SystemMapNodeKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly sectorId?: string;
  readonly repositoryId?: string;
}

export interface SystemMapLayout {
  readonly nodeById: Readonly<Record<string, SystemMapLayoutNode>>;
  readonly sectors: readonly (SystemMapLayoutNode & { readonly ring: number })[];
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly fitBounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export const SYSTEM_MAP_BRANCH_SCALE = 0.78;
export const SYSTEM_MAP_DETAIL_SCALE = 1.35;

/** Fixed 1000×660 logical canvas. */
const CANVAS_W = 1000;
const CANVAS_H = 660;
const CORE_W = 188;
const CORE_H = 96;
const SECTOR_W = 168;
const SECTOR_H = 64;
const REPO_W = 156;
const REPO_H = 52;
const ENTITY_W = 108;
const ENTITY_H = 40;

const QUADRANT_SLOTS = [
  { x: 190, y: 155 },   // 0: upper-left  (AI / Memory)
  { x: 810, y: 155 },   // 1: upper-right (GHOST / GLC)
  { x: 190, y: 330 },   // 2: left-centre (Trading)
  { x: 810, y: 505 },   // 3: lower-right (Products)
] as const;

/** Extra ring positions for overflow sectors (>4). */
const RING1_SLOTS = [
  { x: 500, y: 80 },    // top centre
  { x: 500, y: 580 },   // bottom centre
  { x: 80, y: 330 },    // far left
  { x: 920, y: 330 },   // far right
] as const;

function slotPosition(slot: number): { x: number; y: number } {
  if (slot < 4) return QUADRANT_SLOTS[slot];
  const ring1Idx = slot - 4;
  return RING1_SLOTS[ring1Idx % RING1_SLOTS.length];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nodeSize(kind: SystemMapNodeKind): { width: number; height: number } {
  if (kind === 'core') return { width: CORE_W, height: CORE_H };
  if (kind === 'sector') return { width: SECTOR_W, height: SECTOR_H };
  if (kind === 'repository') return { width: REPO_W, height: REPO_H };
  return { width: ENTITY_W, height: ENTITY_H };
}

/**
 * Map domain labels to fixed quadrant indices.
 * Approved order: upper-left=AI/MEMORY, upper-right=GHOST/GLC,
 * left-centre=TRADING, lower-right=PRODUCTS.
 */
const QUADRANT_LABEL_MATCHERS: readonly { readonly test: RegExp; readonly slot: number }[] = [
  { test: /ai|mem/i, slot: 0 },
  { test: /ghost|glc/i, slot: 1 },
  { test: /trad/i, slot: 2 },
  { test: /prod|social|coach|cold/i, slot: 3 },
];

function quadrantForSector(label: string, fallbackIndex: number): number {
  for (const matcher of QUADRANT_LABEL_MATCHERS) {
    if (matcher.test.test(label)) return matcher.slot;
  }
  return fallbackIndex % 4;
}

function addNode(
  destination: Record<string, SystemMapLayoutNode>,
  id: string,
  kind: SystemMapNodeKind,
  x: number,
  y: number,
  sectorId?: string,
  repositoryId?: string,
): SystemMapLayoutNode {
  const size = nodeSize(kind);
  const node = Object.freeze({ id, kind, x, y, ...size, sectorId, repositoryId });
  destination[id] = node;
  return node;
}

function boundsFor(nodes: readonly SystemMapLayoutNode[], padding: number) {
  if (nodes.length === 0) return { x: 0, y: 0, width: CANVAS_W, height: CANVAS_H };
  const minX = Math.min(...nodes.map((node) => node.x - node.width / 2));
  const minY = Math.min(...nodes.map((node) => node.y - node.height / 2));
  const maxX = Math.max(...nodes.map((node) => node.x + node.width / 2));
  const maxY = Math.max(...nodes.map((node) => node.y + node.height / 2));
  return Object.freeze({
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2,
  });
}

export function systemMapDetailLevel(scale: number): SystemMapDetailLevel {
  if (scale < SYSTEM_MAP_BRANCH_SCALE) return 'overview';
  if (scale < SYSTEM_MAP_DETAIL_SCALE) return 'branches';
  return 'details';
}

/** Drill level from scope/selection — camera zoom is not wired on the DOM System Map. */
export function resolveSystemMapDetailLevel(input: {
  readonly structuralScope?: { readonly kind: string };
  readonly selectedKind?: SystemMapNodeKind;
}): SystemMapDetailLevel {
  if (input.structuralScope?.kind === 'repository') return 'details';
  if (input.structuralScope?.kind === 'domain') return 'branches';
  if (input.selectedKind === 'repository' || input.selectedKind === 'entity') return 'details';
  if (input.selectedKind === 'sector') return 'branches';
  return 'overview';
}

export interface SystemMapLayoutOptions {
  /** When set, layout focuses one domain: hide others, grid its repositories. */
  readonly focusSectorId?: string;
  /** Domain focus = repos only; repository focus may include a capped entity grid. */
  readonly detailLevel?: SystemMapDetailLevel;
  /** When set, only this repository's entities are laid out (details). */
  readonly scopedRepositoryId?: string;
}

function resolveFocusSector(
  model: SystemMapModel,
  focusSectorId: string | undefined,
): SystemMapModel['sectors'][number] | undefined {
  if (focusSectorId === undefined) return undefined;
  const byId = model.sectors.find((sector) => (
    sector.id === focusSectorId || sector.domainEntityId === focusSectorId
  ));
  if (byId !== undefined) return byId;
  return model.sectors.find((sector) => sector.repositoryIds.includes(focusSectorId));
}

/** Focused domain: core + one sector + non-overlapping repo grid (+ optional single-repo entities). */
function layoutFocusedBranch(
  model: SystemMapModel,
  focus: SystemMapModel['sectors'][number],
  modelNodeIds: ReadonlySet<string>,
  options?: SystemMapLayoutOptions,
): SystemMapLayout {
  const nodeById: Record<string, SystemMapLayoutNode> = {};
  const scopedRepositoryId = options?.scopedRepositoryId;
  const showEntities = options?.detailLevel === 'details' && scopedRepositoryId !== undefined;

  addNode(nodeById, model.core.id, 'core', 168, CANVAS_H / 2);
  addNode(nodeById, focus.id, 'sector', 168, 150, focus.id);
  const sectorNode = nodeById[focus.id];
  const sectorLayouts = [Object.freeze({ ...sectorNode, ring: 0 })];

  const repositories = [...focus.repositoryIds].sort(compareStrings)
    .filter((repositoryId) => modelNodeIds.has(repositoryId))
    .filter((repositoryId) => (
      !showEntities || repositoryId === scopedRepositoryId
    ));
  const cols = repositories.length > 4 ? 2 : 1;
  const gapX = 18;
  const gapY = 14;
  const gridW = cols * REPO_W + (cols - 1) * gapX;
  const originX = showEntities ? 340 : 430 + gridW / 2;
  const rows = Math.max(1, Math.ceil(repositories.length / cols));
  const gridH = rows * REPO_H + (rows - 1) * gapY;
  const originY = Math.max(120, (CANVAS_H - gridH) / 2 + REPO_H / 2);

  repositories.forEach((repositoryId, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const rx = originX - (cols === 1 ? 0 : gridW / 2 - REPO_W / 2) + col * (REPO_W + gapX);
    const ry = originY + row * (REPO_H + gapY);
    addNode(nodeById, repositoryId, 'repository', rx, ry, focus.id);
  });

  // Details: only the scoped repository's leaves, in a dedicated non-overlapping panel.
  if (showEntities && scopedRepositoryId !== undefined) {
    const entityIds = model.nodes
      .filter((node) => (
        node.kind === 'entity'
        && node.sectorId === focus.id
        && node.repositoryId === scopedRepositoryId
        && modelNodeIds.has(node.id)
      ))
      .map((node) => node.id)
      .sort(compareStrings)
      .slice(0, 24);
    const entityCols = 3;
    const entityGapX = 12;
    const entityGapY = 10;
    const panelW = entityCols * ENTITY_W + (entityCols - 1) * entityGapX;
    const panelOriginX = 620;
    const entityRows = Math.max(1, Math.ceil(entityIds.length / entityCols));
    const panelH = entityRows * ENTITY_H + (entityRows - 1) * entityGapY;
    const panelOriginY = Math.max(80, (CANVAS_H - panelH) / 2 + ENTITY_H / 2);

    entityIds.forEach((entityId, index) => {
      const col = index % entityCols;
      const row = Math.floor(index / entityCols);
      const x = panelOriginX - panelW / 2 + ENTITY_W / 2 + col * (ENTITY_W + entityGapX);
      const y = panelOriginY + row * (ENTITY_H + entityGapY);
      addNode(nodeById, entityId, 'entity', x, y, focus.id, scopedRepositoryId);
    });
  }

  const positioned = Object.values(nodeById);
  return Object.freeze({
    nodeById: Object.freeze(nodeById),
    sectors: Object.freeze(sectorLayouts),
    bounds: boundsFor(positioned, 40),
    fitBounds: boundsFor(positioned, 40),
  });
}

export function computeSystemMapLayout(
  model: SystemMapModel,
  _previous?: SystemMapLayout,
  options?: SystemMapLayoutOptions,
): SystemMapLayout {
  const nodeById: Record<string, SystemMapLayoutNode> = {};
  const modelNodeIds = new Set(model.nodes.map((node) => node.id));
  const focus = resolveFocusSector(model, options?.focusSectorId);
  if (focus !== undefined) return layoutFocusedBranch(model, focus, modelNodeIds, options);

  // Overview — core + sectors in fixed quadrants (repos not shown at this level).
  addNode(nodeById, model.core.id, 'core', CANVAS_W / 2, CANVAS_H / 2);

  const usedSlots = new Set<number>();
  const sectorSlotById = new Map<string, number>();
  const sectorLayouts: Array<SystemMapLayoutNode & { readonly ring: number }> = [];

  for (const sector of model.sectors) {
    const slot = quadrantForSector(sector.label, model.sectors.indexOf(sector));
    if (!usedSlots.has(slot)) {
      usedSlots.add(slot);
      sectorSlotById.set(sector.id, slot);
    }
  }
  let fallbackIdx = 0;
  for (const sector of model.sectors) {
    if (sectorSlotById.has(sector.id)) continue;
    while (usedSlots.has(fallbackIdx)) fallbackIdx++;
    usedSlots.add(fallbackIdx);
    sectorSlotById.set(sector.id, fallbackIdx);
  }

  for (const sector of model.sectors) {
    const slot = sectorSlotById.get(sector.id) ?? 0;
    const pos = slotPosition(slot);
    addNode(nodeById, sector.id, 'sector', pos.x, pos.y, sector.id);
    const sectorNode = nodeById[sector.id];
    const ring = slot < 4 ? 0 : 1;
    sectorLayouts.push(Object.freeze({ ...sectorNode, ring }));

    // Keep repo positions for branches fallback when no focus (rare); spaced safely.
    const isLeftSide = pos.x < CANVAS_W / 2;
    const dir = isLeftSide ? -1 : 1;
    const repositories = [...sector.repositoryIds].sort(compareStrings)
      .filter((repositoryId) => modelNodeIds.has(repositoryId))
      .slice(0, 8);
    const repoSpacing = Math.max(REPO_H + 10, Math.min(64, 220 / Math.max(repositories.length, 1)));
    repositories.forEach((repositoryId, repositoryIndex) => {
      const offsetX = dir * (SECTOR_W / 2 + REPO_W / 2 + 18);
      const offsetY = (repositoryIndex - (repositories.length - 1) / 2) * repoSpacing;
      const rx = Math.max(100, Math.min(CANVAS_W - 100, sectorNode.x + offsetX));
      const ry = Math.max(50, Math.min(CANVAS_H - 50, sectorNode.y + offsetY));
      addNode(nodeById, repositoryId, 'repository', rx, ry, sector.id);
    });
  }

  // Overview System Map is structural only — leaf entities stay off the canvas.

  const visibleIds = new Set([
    ...model.nodes.filter((node) => node.visible && node.kind !== 'entity').map((node) => node.id),
    ...model.sectors.filter((sector) => !modelNodeIds.has(sector.id)).map((sector) => sector.id),
  ]);
  const positioned = Object.values(nodeById).filter((node) => (
    visibleIds.has(node.id) || node.kind === 'core' || node.kind === 'sector' || node.kind === 'repository'
  ));
  const padding = 48;
  const fitNodes = positioned.filter((node) => node.kind === 'core' || node.kind === 'sector');
  return Object.freeze({
    nodeById: Object.freeze(nodeById),
    sectors: Object.freeze(sectorLayouts),
    bounds: boundsFor(positioned, padding),
    fitBounds: boundsFor(fitNodes.length > 0 ? fitNodes : positioned, padding),
  });
}
