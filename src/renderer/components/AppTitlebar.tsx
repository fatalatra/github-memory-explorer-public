import { Database, Orbit } from 'lucide-react';

export interface AppTitlebarProps {
  owner: string;
  generatedAt: string;
  coverageLabel: string;
  onOpenSourceStatus: () => void;
}

function formatSnapshotDate(timestamp: string): string {
  const value = new Date(timestamp);
  if (!Number.isFinite(value.getTime())) return 'Snapshot date unavailable';
  return `Snapshot ${new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(value)}`;
}

export function AppTitlebar({
  owner,
  generatedAt,
  coverageLabel,
  onOpenSourceStatus,
}: AppTitlebarProps) {
  return (
    <header className="app-titlebar" role="banner">
      <div className="titlebar-identity no-drag">
        <span className="titlebar-mark" aria-hidden="true"><Orbit size={17} strokeWidth={1.8} /></span>
        <strong>GitHub Memory</strong>
        <span className="titlebar-divider" aria-hidden="true" />
        <span className="titlebar-owner">@{owner}</span>
      </div>

      <div className="titlebar-drag-region" aria-hidden="true" />

      <div className="titlebar-trust no-drag">
        <button
          className="titlebar-status control control-compact tabular"
          type="button"
          onClick={onOpenSourceStatus}
          title="Open source and coverage details"
        >
          <Database size={14} aria-hidden="true" />
          <span>{formatSnapshotDate(generatedAt)}</span>
          <span className="status-separator" aria-hidden="true">/</span>
          <span className="coverage-label">{coverageLabel}</span>
        </button>
      </div>
    </header>
  );
}
