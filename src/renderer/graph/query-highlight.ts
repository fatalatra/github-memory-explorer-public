import { toImmutableReadonlySet } from './neighborhood';
import type { ImportCycle, ImportCycleAnalysis } from './cycles';
import { SURPRISE_DEFAULT_THRESHOLD, type Surprise, type SurpriseStats } from './surprises';
import {
  SHORTEST_PATH_DEFAULT_MAX_HOPS,
  type QueryEntityCandidate,
  type QueryRunResult,
} from './query';

/**
 * Explicit highlight contract for palette-driven graph queries. Mirrors the
 * edge-set contract of QueryEdgeSet (`_MOC.md:36`): renderers must accent
 * exactly these nodes/edges — never the induced subgraph between the nodes.
 *
 * `depths` is present for 'affected' and 'neighbors' outcomes (0 = seed);
 * 'path', 'cycles', and 'surprises' highlights are uniform accents.
 * 'cycles'/'surprises' node sets are exactly the endpoints of the listed
 * edges — still an explicit edge set, not an induced subgraph. 'neighbors'
 * depths arrive only when the neighborhood result carries them — producers
 * without depth data still map to a uniform accent.
 *
 * Known gaps (deferred): the Blueprint mode highlight — only the Galaxy
 * path consumes QueryHighlight so far.
 */
export interface QueryHighlight {
  readonly kind: 'path' | 'affected' | 'neighbors' | 'cycles' | 'surprises';
  readonly nodeIds: ReadonlySet<string>;
  readonly edgeIds: ReadonlySet<string>;
  readonly depths?: ReadonlyMap<string, number>;
}

export type QueryHighlightMapping =
  | {
    readonly status: 'apply';
    readonly highlight: QueryHighlight;
    /**
     * Palette hint that accompanies the highlight (surprises stats plus a
     * top-3 why preview, one line per surprise). When present the palette
     * stays open so the notice remains visible.
     */
    readonly notice?: string;
  }
  | { readonly status: 'notice'; readonly message: string }
  | {
    /** Cycles outcomes render as a pickable list in the palette, not a highlight. */
    readonly status: 'cycles';
    readonly analysis: ImportCycleAnalysis;
  }
  | {
    readonly status: 'candidates';
    readonly operand: string;
    readonly candidates: readonly QueryEntityCandidate[];
  }
  | { readonly status: 'error'; readonly message: string };

/**
 * Optional notice-copy extras. `resolveLabel` maps an entity id to its
 * human-readable label for the surprises why preview; when absent — or when
 * it returns undefined/blank — the raw id is kept, so headless callers see
 * no behavior change.
 */
export interface QueryHighlightMappingOptions {
  readonly resolveLabel?: (entityId: string) => string | undefined;
}

function freezeHighlight(
  kind: QueryHighlight['kind'],
  nodeIds: Iterable<string>,
  edgeIds: Iterable<string>,
  depths?: ReadonlyMap<string, number>,
): QueryHighlight {
  const highlight: {
    kind: QueryHighlight['kind'];
    nodeIds: ReadonlySet<string>;
    edgeIds: ReadonlySet<string>;
    depths?: ReadonlyMap<string, number>;
  } = {
    kind,
    nodeIds: toImmutableReadonlySet(nodeIds),
    edgeIds: toImmutableReadonlySet(edgeIds),
  };
  if (depths !== undefined) highlight.depths = depths;
  return Object.freeze(highlight);
}

/**
 * Maps a picked import cycle to its explicit edge-set highlight: exactly the
 * cycle's collapsed import edges and their endpoint files — never the induced
 * subgraph between those files (parallel non-import edges stay out).
 */
export function mapCycleToHighlight(cycle: ImportCycle): QueryHighlight {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const edge of cycle.edges) {
    edgeIds.add(edge.id);
    nodeIds.add(edge.sourceId);
    nodeIds.add(edge.targetId);
  }
  return freezeHighlight('cycles', nodeIds, edgeIds);
}

/** Notice lines beyond the stats row: top surprises with their first reason. */
const SURPRISE_NOTICE_WHY_PREVIEW_COUNT = 3;
/** Hard cap per notice line so the palette hint stays compact. */
const SURPRISE_NOTICE_LINE_MAX = 120;

function truncateNoticeLine(line: string): string {
  return line.length > SURPRISE_NOTICE_LINE_MAX
    ? `${line.slice(0, SURPRISE_NOTICE_LINE_MAX - 1)}…`
    : line;
}

/**
 * Surprises notice: the stats row followed by up to three `· source →
 * target: why[0]` preview lines. The detector already orders surprises by
 * score then edge id, so the preview is deterministic; surprises without a
 * recorded reason are skipped rather than emitting an empty line. Endpoint
 * ids resolve to human-readable labels via `resolveLabel` when the caller
 * provides one (the palette passes the snapshot entity lookup); unresolved
 * or blank labels keep the raw id.
 */
function buildSurprisesNotice(
  stats: SurpriseStats,
  threshold: number,
  surprises: readonly Surprise[],
  resolveLabel?: (entityId: string) => string | undefined,
): string {
  const endpoint = (id: string): string => {
    const label = resolveLabel?.(id)?.trim();
    return label === undefined || label === '' ? id : label;
  };
  const summary = stats.aboveThreshold > stats.returned
    ? `Top ${stats.returned} of ${stats.aboveThreshold} surprises · threshold ${threshold}`
    : `${stats.returned} ${stats.returned === 1 ? 'surprise' : 'surprises'} · threshold ${threshold}`;
  const preview = surprises
    .filter((surprise) => surprise.why.length > 0)
    .slice(0, SURPRISE_NOTICE_WHY_PREVIEW_COUNT)
    .map((surprise) => truncateNoticeLine(
      `· ${endpoint(surprise.edge.source)} → ${endpoint(surprise.edge.target)}: ${surprise.why[0]}`,
    ));
  return [summary, ...preview].join('\n');
}

/**
 * Maps a query outcome to the next palette/graph state. Successful outcomes
 * become a highlight; a missing path becomes a notice; failures stay in the
 * palette as candidates or hint text — never an alert. A `cycles` outcome
 * becomes a pickable palette list; each pick goes through mapCycleToHighlight.
 * `options.resolveLabel` (additive, optional) upgrades notice copy from raw
 * entity ids to human-readable labels — see buildSurprisesNotice.
 */
export function mapQueryOutcomeToHighlight(
  outcome: QueryRunResult,
  options?: QueryHighlightMappingOptions,
): QueryHighlightMapping {
  if (!outcome.ok) {
    if (outcome.reason === 'ambiguous') {
      return { status: 'candidates', operand: outcome.operand, candidates: outcome.candidates };
    }
    if (outcome.reason === 'not-found') {
      return { status: 'error', message: `No entity matches "${outcome.input}".` };
    }
    return { status: 'error', message: outcome.message };
  }

  if (outcome.kind === 'path') {
    if (outcome.result === null) {
      const maxHops = outcome.command.kind === 'path'
        ? outcome.command.maxHops
        : SHORTEST_PATH_DEFAULT_MAX_HOPS;
      return { status: 'notice', message: `No path within ${maxHops} hops.` };
    }
    return {
      status: 'apply',
      highlight: freezeHighlight(
        'path',
        outcome.result.nodes.map((node) => node.id),
        outcome.result.edges.map((edge) => edge.id),
      ),
    };
  }

  if (outcome.kind === 'affected') {
    return {
      status: 'apply',
      highlight: freezeHighlight(
        'affected',
        outcome.result.nodes.map((node) => node.id),
        outcome.result.edges.map((edge) => edge.id),
        new Map(outcome.result.nodes.map((node) => [node.id, node.depth])),
      ),
    };
  }

  if (outcome.kind === 'neighbors') {
    return {
      status: 'apply',
      highlight: freezeHighlight(
        'neighbors',
        outcome.result.nodeIds,
        outcome.result.edgeIds,
        outcome.result.depths,
      ),
    };
  }

  if (outcome.kind === 'cycles') {
    if (outcome.result.cycles.length === 0) {
      return { status: 'notice', message: 'No import cycles.' };
    }
    return { status: 'cycles', analysis: outcome.result };
  }

  const threshold = outcome.command.kind === 'surprises'
    ? outcome.command.threshold
    : SURPRISE_DEFAULT_THRESHOLD;
  const { surprises, stats } = outcome.result;
  if (surprises.length === 0) {
    return { status: 'notice', message: `No surprises at threshold ${threshold}.` };
  }
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const surprise of surprises) {
    edgeIds.add(surprise.edge.id);
    nodeIds.add(surprise.edge.source);
    nodeIds.add(surprise.edge.target);
  }
  return {
    status: 'apply',
    highlight: freezeHighlight('surprises', nodeIds, edgeIds),
    notice: buildSurprisesNotice(stats, threshold, surprises, options?.resolveLabel),
  };
}
