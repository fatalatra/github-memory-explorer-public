import type {
  Entity,
  ProductLayoutName,
  Relationship,
} from '../../shared/contracts';

export const PRODUCT_LAYOUTS = Object.freeze([
  'galaxy',
  'blueprint',
] as const satisfies readonly ProductLayoutName[]);

export function isProductLayout(value: string): value is ProductLayoutName {
  return PRODUCT_LAYOUTS.includes(value as ProductLayoutName);
}

export const BRANCH_COLORS = Object.freeze({
  ghost: '#c9886a',    // muted terracotta
  trading: '#6d8fa6',  // muted steel
  aiMemory: '#7a9a86', // muted sage
  products: '#8a7896', // muted dusty violet
});

export const MODE_PRESENTATION_LABELS: Readonly<Record<ProductLayoutName, string>> = Object.freeze({
  galaxy: 'Orbit Map',
  blueprint: 'System Map',
});

export const PRODUCT_MODE_SHORTCUT_REFERENCE = Object.freeze({
  label: PRODUCT_LAYOUTS.map((layout) => MODE_PRESENTATION_LABELS[layout]).join(' / '),
  shortcut: `Ctrl ${PRODUCT_LAYOUTS.map((_, index) => index + 1).join(' / ')}`,
});

const NEUTRAL_COLOR = '#c8cedb';
const FALLBACK_COLOR = '#7a8294';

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

function colorForDomainLabel(label: string): string | undefined {
  const normalized = label.toLocaleLowerCase('en-US');
  if (normalized.includes('ghost') || normalized.includes('glc')) return BRANCH_COLORS.ghost;
  if (normalized.includes('trading')) return BRANCH_COLORS.trading;
  if (normalized.includes('ai') || normalized.includes('memory')) return BRANCH_COLORS.aiMemory;
  if (normalized.includes('product')) return BRANCH_COLORS.products;
  return undefined;
}

export function resolveEntityBranchColor(
  entity: Entity,
  entitiesById: ReadonlyMap<string, Entity>,
): string {
  if (entity.type === 'owner') return NEUTRAL_COLOR;
  const domain = domainFor(entity, entitiesById);
  return colorForDomainLabel(domain?.label ?? '') ?? FALLBACK_COLOR;
}

export function resolveRelationshipBranchColor(
  relationship: Relationship,
  entitiesById: ReadonlyMap<string, Entity>,
): string {
  const source = entitiesById.get(relationship.source);
  const target = entitiesById.get(relationship.target);
  if (source === undefined || target === undefined) return FALLBACK_COLOR;
  const sourceColor = resolveEntityBranchColor(source, entitiesById);
  const targetColor = resolveEntityBranchColor(target, entitiesById);
  if (source.type === 'owner') return targetColor;
  if (target.type === 'owner') return sourceColor;
  return sourceColor === targetColor ? sourceColor : FALLBACK_COLOR;
}
