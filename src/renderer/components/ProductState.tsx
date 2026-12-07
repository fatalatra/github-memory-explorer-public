import {
  CircleAlert,
  CloudOff,
  Database,
  FilterX,
  MousePointer2,
  RefreshCw,
  Search,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type ProductStateProps =
  | {
    kind: 'first-load';
    generatedAt: string;
    coverageLabel: string;
  }
  | {
    kind: 'no-source';
    onOpenSource: () => void;
  }
  | {
    kind: 'refreshing';
    stage: string;
    completed: number;
    total: number;
    repositoryLabel?: string;
    onCancel: () => void;
  }
  | {
    kind: 'partial';
    loaded: number;
    total: number;
    limitation: string;
    onDetails: () => void;
  }
  | {
    kind: 'stale';
    generatedAt: string;
    onRetry: () => void;
  }
  | {
    kind: 'filtered-empty';
    total: number;
    filters: readonly string[];
    onClearFilters: () => void;
  }
  | {
    kind: 'no-selection';
    modeLabel: string;
    scopeLabel: string;
    onSearch: () => void;
  }
  | {
    kind: 'recoverable-error';
    summary: string;
    repositoryLabel?: string;
    onRetry: () => void;
  }
  | {
    kind: 'empty';
    onReset: () => void;
    onRefresh: () => void;
  }
  | {
    kind: 'corrupt-snapshot';
    quarantinedName: string;
    canRestorePrevious: boolean;
    onRestorePrevious?: () => void;
    onUseBundled: () => void;
  };

interface StatePresentation {
  eyebrow: string;
  title: string;
  icon: LucideIcon;
  tone: 'neutral' | 'warning' | 'danger';
}

const presentations: Record<ProductStateProps['kind'], StatePresentation> = {
  'first-load': { eyebrow: 'Local atlas', title: 'Opening your memory map', icon: Database, tone: 'neutral' },
  'no-source': { eyebrow: 'Source unavailable', title: 'Bundled memory stays usable', icon: CloudOff, tone: 'warning' },
  refreshing: { eyebrow: 'Read-only refresh', title: 'Updating the local snapshot', icon: RefreshCw, tone: 'neutral' },
  partial: { eyebrow: 'Limited coverage', title: 'The visible atlas is incomplete', icon: TriangleAlert, tone: 'warning' },
  stale: { eyebrow: 'Last known good data', title: 'The snapshot may be stale', icon: CloudOff, tone: 'warning' },
  'filtered-empty': { eyebrow: 'Filtered view', title: 'No entities match this scope', icon: FilterX, tone: 'neutral' },
  'no-selection': { eyebrow: 'Atlas workspace', title: 'Choose a point in memory', icon: MousePointer2, tone: 'neutral' },
  'recoverable-error': { eyebrow: 'Workspace preserved', title: 'A refresh step needs attention', icon: CircleAlert, tone: 'danger' },
  empty: { eyebrow: 'Map recovery', title: 'No valid map is available', icon: CloudOff, tone: 'warning' },
  'corrupt-snapshot': { eyebrow: 'Recovery boundary', title: 'Invalid snapshot quarantined', icon: ShieldAlert, tone: 'danger' },
};

function ProductStateBody(props: ProductStateProps) {
  switch (props.kind) {
    case 'first-load':
      return <p>Loading the bundled snapshot generated <span className="tabular">{props.generatedAt}</span>. {props.coverageLabel}.</p>;
    case 'no-source':
      return (
        <>
          <p>GitHub CLI authentication is required for a fresh read-only snapshot. Existing bundled data remains available.</p>
          <button className="control primary-action" type="button" onClick={props.onOpenSource}>Review source setup</button>
        </>
      );
    case 'refreshing': {
      const safeTotal = Math.max(1, props.total);
      const safeCompleted = Math.max(0, Math.min(props.completed, safeTotal));
      const progress = Math.max(0, Math.min(100, (safeCompleted / safeTotal) * 100));
      return (
        <>
          <p>{props.stage}{props.repositoryLabel === undefined ? '' : ` · ${props.repositoryLabel}`}</p>
          {props.total > 0 ? (
            <>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={props.total} aria-valuenow={safeCompleted}>
                <span style={{ width: `${progress}%` }} />
              </div>
              <span className="state-meta tabular">{safeCompleted} of {props.total}</span>
            </>
          ) : (
            <span className="state-meta tabular" role="status">Progress total unavailable</span>
          )}
          <button className="control" type="button" onClick={props.onCancel}>Cancel refresh</button>
        </>
      );
    }
    case 'partial':
      return (
        <>
          <p>{props.limitation}</p>
          <span className="state-meta tabular">Loaded {props.loaded} of {props.total}</span>
          <button className="control" type="button" onClick={props.onDetails}>View coverage details</button>
        </>
      );
    case 'stale':
      return (
        <>
          <p>Keeping the last stable snapshot from <span className="tabular">{props.generatedAt}</span>. No workspace state was discarded.</p>
          <button className="control primary-action" type="button" onClick={props.onRetry}>Retry refresh</button>
        </>
      );
    case 'filtered-empty':
      return (
        <>
          <p className="tabular">0 of {props.total} entities are visible with the active filters.</p>
          <div className="state-chips">{props.filters.map((filter) => <span className="scope-chip" key={filter}>{filter}</span>)}</div>
          <button className="control" type="button" onClick={props.onClearFilters}>Clear filters</button>
        </>
      );
    case 'no-selection':
      return (
        <>
          <p>{props.modeLabel} is scoped to <strong>{props.scopeLabel}</strong>. Search the local index or choose a saved entity to inspect its evidence.</p>
          <button className="control primary-action" type="button" onClick={props.onSearch}><Search size={16} aria-hidden="true" />Search memory</button>
          <span className="state-hint">Ctrl K opens the same command surface from anywhere.</span>
        </>
      );
    case 'recoverable-error':
      return (
        <>
          <p>{props.summary}</p>
          {props.repositoryLabel === undefined ? null : <span className="state-meta">Affected repository: {props.repositoryLabel}</span>}
          <button className="control primary-action" type="button" onClick={props.onRetry}>Retry</button>
        </>
      );
    case 'empty':
      return (
        <>
          <p>There is no valid projection to target yet. Reset from the bundled snapshot or refresh the local source.</p>
          <div className="state-actions">
            <button className="control" type="button" onClick={props.onReset}>Reset</button>
            <button className="control primary-action" type="button" onClick={props.onRefresh}>Refresh</button>
          </div>
        </>
      );
    case 'corrupt-snapshot':
      return (
        <>
          <p><span className="mono">{props.quarantinedName}</span> was isolated. It will not replace a valid snapshot.</p>
          <div className="state-actions">
            {props.canRestorePrevious && props.onRestorePrevious !== undefined ? (
              <button className="control" type="button" onClick={props.onRestorePrevious}>Restore previous</button>
            ) : null}
            <button className="control primary-action" type="button" onClick={props.onUseBundled}>Use bundled snapshot</button>
          </div>
        </>
      );
  }
}

export function ProductState(props: ProductStateProps) {
  const presentation = presentations[props.kind];
  const Icon = presentation.icon;
  return (
    <section className="product-state" data-state={props.kind} data-tone={presentation.tone} aria-live="polite">
      <span className="product-state-orbit" aria-hidden="true">
        <span /><Icon size={28} strokeWidth={1.65} />
      </span>
      <span className="eyebrow">{presentation.eyebrow}</span>
      <h1>{presentation.title}</h1>
      <div className="product-state-body"><ProductStateBody {...props} /></div>
    </section>
  );
}
