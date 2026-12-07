import {
  Activity,
  Database,
  PanelLeft,
  PanelRight,
  Rows3,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';

import type { ExplorerState } from '../../shared/contracts';
import { useModalFocus } from './AppShell';

export interface SettingsDialogProps {
  open: boolean;
  owner: string;
  sourceLabel: string;
  generatedAt: string;
  coverageLabel: string;
  density: ExplorerState['density'];
  effectsQuality: ExplorerState['effectsQuality'];
  reducedMotion: boolean;
  systemReducedMotion: boolean;
  collapsedPanels: ExplorerState['collapsedPanels'];
  expertCommands: boolean;
  onDensityChange: (density: ExplorerState['density']) => void;
  onEffectsQualityChange: (preference: ExplorerState['effectsQuality']) => void;
  onReducedMotionChange: (reduced: boolean) => void;
  onPanelCollapsedChange: (panel: 'left' | 'right', collapsed: boolean) => void;
  onExpertCommandsChange: (enabled: boolean) => void;
  onClose: () => void;
}

function formatGeneratedAt(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function SettingsDialog({
  open,
  owner,
  sourceLabel,
  generatedAt,
  coverageLabel,
  density,
  effectsQuality,
  reducedMotion,
  systemReducedMotion,
  collapsedPanels,
  expertCommands,
  onDensityChange,
  onEffectsQualityChange,
  onReducedMotionChange,
  onPanelCollapsedChange,
  onExpertCommandsChange,
  onClose,
}: SettingsDialogProps) {
  const dialogRef = useModalFocus<HTMLElement>(open, onClose);
  if (!open) return null;

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target) onClose();
    }}>
      <section
        ref={dialogRef}
        className="settings-dialog modal-surface"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <span className="eyebrow">Local preferences</span>
            <h2>Settings</h2>
          </div>
          <button
            data-dialog-initial-focus="true"
            className="icon-button control"
            type="button"
            aria-label="Close settings"
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        <div className="settings-body">
          <section className="settings-section" aria-labelledby="settings-source-title">
            <div className="settings-section-title">
              <Database size={17} aria-hidden="true" />
              <div><h3 id="settings-source-title">Source</h3><p>Read-only snapshot identity and diagnostics.</p></div>
            </div>
            <dl className="settings-facts">
              <dt>Owner</dt><dd>@{owner}</dd>
              <dt>Active source</dt><dd>{sourceLabel}</dd>
              <dt>Generated</dt><dd className="tabular">{formatGeneratedAt(generatedAt)}</dd>
              <dt>Coverage</dt><dd>{coverageLabel}</dd>
              <dt>Safety</dt><dd><ShieldCheck size={14} aria-hidden="true" /> Sanitized local data only</dd>
            </dl>
          </section>

          <section className="settings-section" aria-labelledby="settings-density-title">
            <div className="settings-section-title">
              <Rows3 size={17} aria-hidden="true" />
              <div><h3 id="settings-density-title">Density</h3><p>Adjust shell spacing without changing the data model.</p></div>
            </div>
            <div className="segmented-control" role="group" aria-label="Interface density">
              <button
                className="control"
                type="button"
                aria-label="Compact density"
                aria-pressed={density === 'compact'}
                onClick={() => onDensityChange('compact')}
              >Compact</button>
              <button
                className="control"
                type="button"
                aria-label="Comfortable density"
                aria-pressed={density === 'comfortable'}
                onClick={() => onDensityChange('comfortable')}
              >Comfortable</button>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-motion-title">
            <div className="settings-section-title">
              <Activity size={17} aria-hidden="true" />
              <div><h3 id="settings-motion-title">Effects and motion</h3><p>Adaptive GPU effects with an accessibility override.</p></div>
            </div>
            <div className="segmented-control settings-quality-control" role="group" aria-label="Graph effects quality">
              <button
                className="control"
                type="button"
                aria-label="Automatic effects quality"
                aria-pressed={effectsQuality === 'auto'}
                onClick={() => onEffectsQualityChange('auto')}
              >Auto</button>
              <button
                className="control"
                type="button"
                aria-label="Ultra effects quality"
                aria-pressed={effectsQuality === 'ultra'}
                onClick={() => onEffectsQualityChange('ultra')}
              >Ultra</button>
            </div>
            <button
              className="settings-toggle control"
              type="button"
              aria-label="Reduce motion"
              aria-pressed={reducedMotion}
              onClick={() => onReducedMotionChange(!reducedMotion)}
            >
              <span>Reduce motion</span>
              <span className="toggle-track" aria-hidden="true"><span /></span>
            </button>
            <p className="settings-explanation">
              Reduced Motion overrides animated GPU effects without changing the saved Auto or Ultra choice.
            </p>
            {systemReducedMotion ? (
              <p className="settings-status" role="status">
                Reduced motion is currently required by the operating system.
              </p>
            ) : null}
          </section>

          <section className="settings-section" aria-labelledby="settings-panels-title">
            <div className="settings-section-title">
              <PanelLeft size={17} aria-hidden="true" />
              <div><h3 id="settings-panels-title">Panels</h3><p>Keep the atlas center dominant at any supported width.</p></div>
            </div>
            <div className="panel-toggles">
              <button
                className="control"
                type="button"
                aria-label={`${collapsedPanels.left ? 'Expand' : 'Collapse'} navigation panel`}
                aria-pressed={collapsedPanels.left}
                onClick={() => onPanelCollapsedChange('left', !collapsedPanels.left)}
              ><PanelLeft size={15} aria-hidden="true" />Navigation</button>
              <button
                className="control"
                type="button"
                aria-label={`${collapsedPanels.right ? 'Expand' : 'Collapse'} inspector panel`}
                aria-pressed={collapsedPanels.right}
                onClick={() => onPanelCollapsedChange('right', !collapsedPanels.right)}
              ><PanelRight size={15} aria-hidden="true" />Inspector</button>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-advanced-title">
            <div className="settings-section-title">
              <Terminal size={17} aria-hidden="true" />
              <div><h3 id="settings-advanced-title">Advanced</h3><p>Power-user surface, off by default.</p></div>
            </div>
            <button
              className="settings-toggle control"
              type="button"
              aria-label="Expert commands"
              aria-pressed={expertCommands}
              onClick={() => onExpertCommandsChange(!expertCommands)}
            >
              <span>Expert commands</span>
              <span className="toggle-track" aria-hidden="true"><span /></span>
            </button>
            <p className="settings-explanation">
              Shows graph queries, export, re-import, reset and other advanced actions in the command palette.
            </p>
          </section>
        </div>
      </section>
    </div>
  );
}
