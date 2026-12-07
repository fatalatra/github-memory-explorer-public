import { CircleHelp, Database, ShieldCheck } from 'lucide-react';

export interface StatusBarProps {
  sourceLabel: string;
  coverageLabel: string;
  generatedAt: string;
  visibleEntities: number;
  totalEntities: number;
  relationshipCount: number;
  onOpenKeyboardReference: () => void;
}

export function formatUpdatedAt(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return 'Updated time unavailable';
  return `Updated ${new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)}`;
}

export function StatusBar({
  sourceLabel,
  coverageLabel,
  generatedAt,
  visibleEntities,
  totalEntities,
  relationshipCount,
  onOpenKeyboardReference,
}: StatusBarProps) {
  return (
    <footer className="status-bar" role="status" aria-label="Snapshot status">
      <span className="status-item status-source"><Database size={13} aria-hidden="true" />{sourceLabel}</span>
      <span className="status-item status-coverage"><ShieldCheck size={13} aria-hidden="true" />{coverageLabel}</span>
      <span className="status-item tabular">{visibleEntities} of {totalEntities} entities</span>
      <span className="status-item tabular status-relationships">{relationshipCount} relationships</span>
      <span className="status-item tabular status-updated">{formatUpdatedAt(generatedAt)}</span>
      <button className="status-help" type="button" aria-label="Keyboard shortcuts" onClick={onOpenKeyboardReference}>
        <CircleHelp size={13} aria-hidden="true" />
        <span>Shortcuts</span>
        <kbd>?</kbd>
      </button>
    </footer>
  );
}
