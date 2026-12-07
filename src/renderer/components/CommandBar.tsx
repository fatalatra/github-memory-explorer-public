import {
  Database,
  Orbit,
  Search,
  Workflow,
} from 'lucide-react';

import type { ProductLayoutName } from '../../shared/contracts';
import { MODE_PRESENTATION_LABELS, PRODUCT_LAYOUTS } from '../graph/mode-visual-language';

export interface CommandBarProps {
  mode: ProductLayoutName;
  scopeLabel: string;
  isFiltered: boolean;
  onOpenPalette: () => void;
  onModeChange: (mode: ProductLayoutName) => void;
  onOpenSourceStatus: () => void;
}

const viewIcons: Readonly<Record<ProductLayoutName, typeof Orbit>> = Object.freeze({
  galaxy: Orbit,
  blueprint: Workflow,
});

export function CommandBar({
  mode,
  scopeLabel,
  isFiltered,
  onOpenPalette,
  onModeChange,
  onOpenSourceStatus,
}: CommandBarProps) {
  return (
    <section className="command-bar" aria-label="Command bar">
      <button
        className="search-command control"
        type="button"
        aria-label="Search or command"
        onClick={onOpenPalette}
      >
        <Search size={17} aria-hidden="true" />
        <span className="search-command-label">Search or command</span>
        <kbd>Ctrl K</kbd>
      </button>

      <div className="view-switcher" role="group" aria-label="Atlas view">
        {PRODUCT_LAYOUTS.map((id) => {
          const Icon = viewIcons[id];
          const label = MODE_PRESENTATION_LABELS[id];
          return (
          <button
            className="view-tab control"
            type="button"
            key={id}
            aria-label={label}
            aria-pressed={mode === id}
            onClick={() => onModeChange(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
          );
        })}
      </div>

      <section className="scope-strip" aria-label="Current scope">
        <span className="scope-kicker">Scope</span>
        <span className="scope-chip" data-filtered={isFiltered || undefined}>{scopeLabel}</span>
      </section>

      <button
        className="source-action control"
        type="button"
        aria-label="Source status"
        title="Open source and coverage diagnostics"
        onClick={onOpenSourceStatus}
      >
        <Database size={16} aria-hidden="true" />
        <span>Source status</span>
      </button>
    </section>
  );
}
