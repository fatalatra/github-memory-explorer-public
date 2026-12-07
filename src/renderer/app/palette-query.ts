import type { MemoryGraph } from '../graph/build-graph';
import { parseQuery, type QueryCommand, type QueryEntityCandidate } from '../graph/query';

export type QueryKeyword = 'path' | 'affected' | 'neighbors' | 'cycles' | 'surprises';

const QUERY_KEYWORDS: readonly QueryKeyword[] = ['path', 'affected', 'neighbors', 'cycles', 'surprises'];

/**
 * Query-mode detection for the Command Palette: the input is a graph query
 * when its first word is one of the structured query keywords
 * (case-insensitive). Lookalike prefixes ("pathway", "surprise") stay plain
 * search.
 */
export function detectQueryKeyword(input: string): QueryKeyword | null {
  const match = /^(?<keyword>path|affected|neighbors|cycles|surprises)(?=\s|$)/iu.exec(input.normalize('NFKC').trimStart());
  if (match?.groups === undefined) return null;
  const keyword = match.groups.keyword!.toLocaleLowerCase('en-US') as QueryKeyword;
  return QUERY_KEYWORDS.includes(keyword) ? keyword : null;
}

export type PaletteQueryPreview =
  | { readonly status: 'ready'; readonly summary: string }
  | {
    readonly status: 'candidates';
    readonly operand: string;
    readonly candidates: readonly QueryEntityCandidate[];
  }
  | { readonly status: 'error'; readonly message: string };

export function summarizeQueryCommand(command: QueryCommand): string {
  switch (command.kind) {
    case 'path':
      return `Shortest path, up to ${command.maxHops} hops`;
    case 'affected':
      return `Dependents up to depth ${command.depth}`;
    case 'neighbors':
      return `Neighborhood depth ${command.depth}`;
    case 'cycles':
      return `Import cycles up to length ${command.lengthBound}`;
    case 'surprises':
      return `Surprising connections, score ≥ ${command.threshold}`;
  }
}

/**
 * Live, cheap palette preview: parse-only (no traversal), so typing stays
 * responsive even on large graphs. Returns undefined outside query mode.
 */
export function buildPaletteQueryPreview(graph: MemoryGraph, input: string): PaletteQueryPreview | undefined {
  if (detectQueryKeyword(input) === null) return undefined;
  const parsed = parseQuery(graph, input);
  if (parsed.ok) return { status: 'ready', summary: summarizeQueryCommand(parsed.command) };
  if (parsed.reason === 'ambiguous') {
    return { status: 'candidates', operand: parsed.operand, candidates: parsed.candidates };
  }
  if (parsed.reason === 'not-found') {
    return { status: 'error', message: `No entity matches "${parsed.input}".` };
  }
  return { status: 'error', message: parsed.message };
}

function withTrailingModifier(id: string, rawOperand: string): string {
  const match = /\s+(?<modifier>\d+|all)$/u.exec(rawOperand);
  return match?.groups === undefined ? id : `${id} ${match.groups.modifier}`;
}

/**
 * Rebuilds the query input with the chosen candidate's exact id substituted
 * for the ambiguous operand, preserving a trailing depth/maxHops modifier.
 * The result re-parses to an executable query (exact-id resolution).
 */
export function rewriteQueryWithCandidate(
  input: string,
  operand: string,
  candidate: QueryEntityCandidate,
): string {
  const keyword = detectQueryKeyword(input);
  const text = input.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const rest = text.slice(text.indexOf(' ') + 1).trim();
  if (keyword === 'path') {
    const parts = rest.split('->').map((part) => part.trim());
    const sourceRaw = parts[0] ?? '';
    const targetRaw = parts[1] ?? '';
    if (operand === 'source') return `path ${candidate.id} -> ${targetRaw}`;
    return `path ${sourceRaw} -> ${withTrailingModifier(candidate.id, targetRaw)}`;
  }
  return `${keyword ?? ''} ${withTrailingModifier(candidate.id, rest)}`;
}
