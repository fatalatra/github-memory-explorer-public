import {
  ArrowRight,
  Command,
  FileText,
  GitBranch,
  Hash,
  Repeat,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { ExplorerAction, ExplorerActionGroup } from '../app/actions';
import type { PaletteScope } from '../app/explorer-store';
import { rewriteQueryWithCandidate, type PaletteQueryPreview } from '../app/palette-query';
import type { SearchResult } from '../app/search-index';
import type { ImportCycle, ImportCycleAnalysis } from '../graph/cycles';
import { QUERY_SYNTAX } from '../graph/query';
import { useModalFocus } from './AppShell';

export interface CommandPaletteProps {
  open: boolean;
  scope: PaletteScope;
  query: string;
  results: readonly SearchResult[];
  actions: readonly ExplorerAction[];
  /**
   * Expert commands setting. Graph-query live previews (`path `, `affected `,
   * …) render only when this is true; with the default quiet mode the typed
   * input stays a plain search.
   */
  expertCommands: boolean;
  queryPreview?: PaletteQueryPreview;
  queryNotice?: string | null;
  /** Cycles outcome awaiting a pick; renders as a list like the candidates. */
  queryCycles?: ImportCycleAnalysis | null;
  onQueryChange: (value: string) => void;
  onSelectResult: (result: SearchResult) => void;
  onAction: (action: ExplorerAction) => void;
  onRunQuery: (input: string) => void;
  onSelectCycle?: (cycle: ImportCycle) => void;
  onClose: () => void;
}

const actionGroupLabels: Record<ExplorerActionGroup, string> = {
  'go-to': 'Go to',
  action: 'Actions',
  view: 'Views',
  system: 'System',
};

function resultIcon(result: SearchResult): LucideIcon {
  if (result.entity.type === 'repository') return GitBranch;
  if (result.entity.type === 'commit' || result.entity.type === 'pullRequest') return Hash;
  return FileText;
}

function groupActions(actions: readonly ExplorerAction[]) {
  return (['go-to', 'view', 'action', 'system'] as const)
    .map((group) => ({ group, items: actions.filter((action) => action.group === group) }))
    .filter(({ items }) => items.length > 0);
}

function normalizeCommandQuery(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim().replace(/\s+/gu, ' ');
}

function matchesAction(action: ExplorerAction, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true;
  return [action.label, action.shortcut, action.id]
    .filter((value): value is string => value !== undefined)
    .some((value) => normalizeCommandQuery(value).includes(normalizedQuery));
}

export function CommandPalette({
  open,
  scope,
  query,
  results,
  actions,
  expertCommands,
  queryPreview,
  queryNotice,
  queryCycles,
  onQueryChange,
  onSelectResult,
  onAction,
  onRunQuery,
  onSelectCycle,
  onClose,
}: CommandPaletteProps) {
  const dialogRef = useModalFocus<HTMLElement>(open, onClose);
  if (!open) return null;
  const queryMode = expertCommands && queryPreview !== undefined;
  const cycleList = queryCycles !== undefined && queryCycles !== null && queryCycles.cycles.length > 0
    ? queryCycles
    : undefined;
  const hasQuery = query.trim().length > 0;
  const normalizedQuery = normalizeCommandQuery(query);
  const groups = groupActions(actions.filter((action) => matchesAction(action, normalizedQuery)));
  const entityResults = scope === 'active'
    ? results.filter((result) => !result.outsideActiveFilters)
    : results;
  const hasMatches = groups.length > 0 || entityResults.length > 0;
  const onPaletteKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-palette-item="true"]')];
    if (items.length === 0) return;
    const target = event.target;
    const typing = target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable);
    if (event.key === 'Enter' && target instanceof HTMLInputElement) {
      event.preventDefault();
      items[0].click();
      return;
    }
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number | undefined;
    if (event.key === 'ArrowDown' || (!typing && event.key.toLowerCase() === 'j')) {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    }
    if (event.key === 'ArrowUp' || (!typing && event.key.toLowerCase() === 'k')) {
      nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
    }
    if (!typing && event.key === 'Home') nextIndex = 0;
    if (!typing && event.key === 'End') nextIndex = items.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    items[nextIndex].focus();
  };

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target) onClose();
    }}>
      <section
        ref={dialogRef}
        className="command-palette modal-surface"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
        onKeyDown={onPaletteKeyDown}
      >
        <header className="palette-header">
          <div>
            <span className="eyebrow">Command center</span>
            <h2>Search memory</h2>
          </div>
          <div className="palette-scope">
            <span>{scope === 'global' ? 'All indexed memory' : 'Current view and filters'}</span>
            <button className="icon-button control" type="button" aria-label="Close command palette" onClick={onClose}>
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </header>

        <label className="palette-search">
          <Search size={18} aria-hidden="true" />
          <input
            data-dialog-initial-focus="true"
            type="search"
            role="searchbox"
            aria-label="Search memory"
            placeholder={queryMode ? QUERY_SYNTAX : 'Repository, path, SHA, pull request or action'}
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
          />
          <kbd>Esc</kbd>
        </label>

        <div className="palette-results">
          {queryMode ? (
            <section className="palette-section" aria-labelledby="palette-query-title">
              <div className="palette-section-heading">
                <h3 id="palette-query-title">Graph query</h3>
                {cycleList !== undefined ? (
                  <span>{cycleList.stats.truncated
                    ? `top ${cycleList.cycles.length} of ${cycleList.stats.cyclesFound}`
                    : `${cycleList.cycles.length} ${cycleList.cycles.length === 1 ? 'cycle' : 'cycles'}`}</span>
                ) : queryPreview.status === 'ready' ? <span>Enter to run · Esc to close</span> : null}
              </div>
              {cycleList !== undefined ? (
                <div className="command-list">
                  {cycleList.cycles.map((cycle) => {
                    const route = [...cycle.files, cycle.files[0]!].join(' → ');
                    return (
                      <button
                        className="command-row"
                        type="button"
                        key={`${cycle.files.join('→')}#${cycle.edges[0]!.id}`}
                        data-palette-item="true"
                        onClick={() => onSelectCycle?.(cycle)}
                        aria-label={`Highlight import cycle ${route}`}
                      >
                        <span className="command-row-icon" aria-hidden="true"><Repeat size={16} /></span>
                        <span className="command-row-copy">
                          <strong>{route} (len {cycle.length})</strong>
                          <small>{cycle.edges.length} import {cycle.edges.length === 1 ? 'edge' : 'edges'} · Enter/click to highlight</small>
                        </span>
                        <ArrowRight size={15} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {cycleList === undefined && queryPreview.status === 'ready' ? (
                <div className="command-list">
                  <button
                    className="command-row"
                    type="button"
                    data-palette-item="true"
                    onClick={() => onRunQuery(query)}
                    aria-label={`Run query: ${queryPreview.summary}`}
                  >
                    <span className="command-row-icon" aria-hidden="true"><GitBranch size={16} /></span>
                    <span className="command-row-copy">
                      <strong>Run query</strong>
                      <small>{queryPreview.summary}</small>
                    </span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              {queryPreview.status === 'candidates' ? (
                <div className="command-list">
                  {queryPreview.candidates.slice(0, 8).map((candidate) => (
                    <button
                      className="command-row"
                      type="button"
                      key={candidate.id}
                      data-palette-item="true"
                      onClick={() => onRunQuery(rewriteQueryWithCandidate(query, queryPreview.operand, candidate))}
                      aria-label={`${candidate.label}, ${candidate.type}`}
                    >
                      <span className="command-row-icon" aria-hidden="true"><Hash size={16} /></span>
                      <span className="command-row-copy">
                        <strong>{candidate.label}</strong>
                        <small>{candidate.type} · pick to run with exact id</small>
                      </span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : null}
              {queryPreview.status === 'error' ? (
                <div className="palette-empty" role="status">
                  <Search size={18} aria-hidden="true" />
                  <span>{queryPreview.message}</span>
                </div>
              ) : null}
              {queryNotice !== undefined && queryNotice !== null ? (
                <div className="palette-empty" role="status">
                  <Search size={18} aria-hidden="true" />
                  <span>{queryNotice}</span>
                </div>
              ) : null}
            </section>
          ) : hasQuery ? (
            <>
              {entityResults.length > 0 ? (
                <section className="palette-section" aria-labelledby="palette-results-title">
                  <div className="palette-section-heading">
                    <h3 id="palette-results-title">Entities</h3>
                    <span>{entityResults.length} {entityResults.length === 1 ? 'result' : 'results'}</span>
                  </div>
                  <div className="command-list">
                    {entityResults.slice(0, 12).map((result) => {
                      const Icon = resultIcon(result);
                      return (
                        <button
                          className="command-row"
                          type="button"
                          key={result.entity.id}
                          onClick={() => onSelectResult(result)}
                          aria-label={`${result.entity.label}, ${result.scopeLabel}`}
                          data-palette-item="true"
                        >
                          <span className="command-row-icon" aria-hidden="true"><Icon size={16} /></span>
                          <span className="command-row-copy">
                            <strong>{result.entity.label}</strong>
                            <small>{result.scopeLabel}{result.outsideActiveFilters ? ' · Outside current scope' : ''}</small>
                          </span>
                          <span className="match-kind">{result.matchKind.replaceAll('-', ' ')}</span>
                          <ArrowRight size={15} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}
              {groups.map(({ group, items }) => (
                <section className="palette-section" key={group} aria-labelledby={`palette-group-${group}`}>
                  <div className="palette-section-heading">
                    <h3 id={`palette-group-${group}`}>{actionGroupLabels[group]}</h3>
                  </div>
                  <div className="command-list">
                    {items.map((action) => (
                      <button
                        className="command-row"
                        type="button"
                        key={action.id}
                        onClick={() => onAction(action)}
                        aria-label={action.label}
                        data-palette-item="true"
                      >
                        <span className="command-row-icon" aria-hidden="true">
                          {action.id === 'open-settings' ? <Settings size={16} /> : action.group === 'system' ? <Command size={16} /> : <ArrowRight size={16} />}
                        </span>
                        <span className="command-row-copy"><strong>{action.label}</strong></span>
                        {action.shortcut === undefined ? null : <kbd>{action.shortcut}</kbd>}
                        <ArrowRight size={15} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {hasMatches ? null : (
                <div className="palette-empty">
                  <Search size={18} aria-hidden="true" />
                  <span>No entity or available command matches this query.</span>
                </div>
              )}
            </>
          ) : groups.map(({ group, items }) => (
            <section className="palette-section" key={group} aria-labelledby={`palette-group-${group}`}>
              <div className="palette-section-heading">
                <h3 id={`palette-group-${group}`}>{actionGroupLabels[group]}</h3>
              </div>
              <div className="command-list">
                {items.map((action) => (
                  <button
                    className="command-row"
                    type="button"
                    key={action.id}
                    onClick={() => onAction(action)}
                    aria-label={action.label}
                    data-palette-item="true"
                  >
                    <span className="command-row-icon" aria-hidden="true">
                      {action.id === 'open-settings' ? <Settings size={16} /> : action.group === 'system' ? <Command size={16} /> : <ArrowRight size={16} />}
                    </span>
                    <span className="command-row-copy"><strong>{action.label}</strong></span>
                    {action.shortcut === undefined ? null : <kbd>{action.shortcut}</kbd>}
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
