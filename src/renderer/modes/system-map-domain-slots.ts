export const SYSTEM_MAP_OTHER_DOMAINS_ID = 'system:other-domains';

export type SystemMapDomainSlot = 'ai' | 'trading' | 'unassigned' | 'ghost' | 'products';

function normalizedWords(sector: { readonly id: string; readonly label: string }): ReadonlySet<string> {
  return new Set(`${sector.label} ${sector.id}`
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' '));
}

export function systemMapDomainSlot(sector: { readonly id: string; readonly label: string }): SystemMapDomainSlot | undefined {
  const words = normalizedWords(sector);
  if (words.has('ai') || words.has('memory')) return 'ai';
  if (words.has('trading')) return 'trading';
  if (words.has('unassigned') || words.has('unsorted')) return 'unassigned';
  if (words.has('ghost') || words.has('glc')) return 'ghost';
  if (words.has('products') || words.has('product')) return 'products';
  return undefined;
}
