import { useMemo } from 'react';

import {
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  CircleDot,
  Clock3,
  FileText,
  Link2,
  Pin,
  PinOff,
} from 'lucide-react';

import type { Entity, Relationship } from '../../shared/contracts';
import { formatEdgeProvenance } from '../graph/edge-trust';
import { groupInspectorLinks } from '../graph/inspector-links';

export type InspectorTab = 'details' | 'links' | 'history';

export interface InspectorLink {
  relationship: Relationship;
  entity: Entity;
  direction: 'inbound' | 'outbound';
}

export interface InspectorProps {
  entity?: Entity;
  repositoryLabel?: string;
  links: readonly InspectorLink[];
  history: readonly Entity[];
  activeTab: InspectorTab;
  saved: boolean;
  inspectorMode: 'follow' | 'pinned';
  collapsed: boolean;
  onTabChange: (tab: InspectorTab) => void;
  onToggleSaved: () => void;
  onToggleInspectorMode: () => void;
  onSelectEntity: (entity: Entity) => void;
  onExpand: () => void;
}

function formatTimestamp(timestamp: string | undefined): string | undefined {
  if (timestamp === undefined) return undefined;
  const value = new Date(timestamp);
  if (!Number.isFinite(value.getTime())) return timestamp;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

function entityIdentifier(entity: Entity): string | undefined {
  if (entity.path !== undefined) return entity.path;
  if (entity.sha !== undefined) return entity.sha;
  if (entity.number !== undefined) return `#${entity.number}`;
  return undefined;
}

function availableTabs(
  entity: Entity | undefined,
  links: readonly InspectorLink[],
  history: readonly Entity[],
): readonly InspectorTab[] {
  if (entity === undefined) return [];
  const tabs: InspectorTab[] = ['details'];
  if (links.length > 0) tabs.push('links');
  if (history.length > 0) tabs.push('history');
  return tabs;
}

const tabLabels: Record<InspectorTab, string> = {
  details: 'Details',
  links: 'Links',
  history: 'History',
};

export function Inspector({
  entity,
  repositoryLabel,
  links,
  history,
  activeTab,
  saved,
  inspectorMode,
  collapsed,
  onTabChange,
  onToggleSaved,
  onToggleInspectorMode,
  onSelectEntity,
  onExpand,
}: InspectorProps) {
  // Hook перед любым early return: группировка связей по trust-badge
  // (EXTRACTED → INFERRED → AMBIGUOUS) и relation-типу, сортировка
  // детерминированная — см. graph/inspector-links.ts.
  const linkGroups = useMemo(
    () => groupInspectorLinks(links, (link) => link.entity.label),
    [links],
  );
  if (collapsed) {
    return (
      <aside className="inspector inspector-collapsed" aria-label="Inspector">
        <button className="icon-button control" type="button" aria-label="Expand inspector" onClick={onExpand}>
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const tabs = availableTabs(entity, links, history);
  const resolvedTab = tabs.includes(activeTab) ? activeTab : 'details';
  const identifier = entity === undefined ? undefined : entityIdentifier(entity);
  const selectAndFocusTab = (tab: InspectorTab) => {
    onTabChange(tab);
    requestAnimationFrame(() => document.getElementById(`inspector-tab-${tab}`)?.focus());
  };
  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, tab: InspectorTab) => {
    const index = tabs.indexOf(tab);
    let nextIndex: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    selectAndFocusTab(tabs[nextIndex]);
  };

  return (
    <aside className="inspector" aria-label="Inspector">
      <header className="inspector-header">
        <div>
          <span className="eyebrow">Inspector</span>
          <h2>{entity?.label ?? 'Nothing selected'}</h2>
        </div>
        {entity === undefined ? null : (
          <div className="inspector-actions">
            <button
              className="icon-button control"
              type="button"
              aria-label={saved ? 'Remove saved pin' : 'Save pin'}
              title={saved ? 'Remove saved pin' : 'Save pin'}
              onClick={onToggleSaved}
            >
              {saved ? <BookmarkCheck size={16} aria-hidden="true" /> : <Bookmark size={16} aria-hidden="true" />}
            </button>
            <button
              className="icon-button control"
              type="button"
              aria-label={inspectorMode === 'pinned' ? 'Follow selection in inspector' : 'Pin inspector'}
              title={inspectorMode === 'pinned' ? 'Follow selection' : 'Pin inspector'}
              onClick={onToggleInspectorMode}
            >
              {inspectorMode === 'pinned' ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
            </button>
          </div>
        )}
      </header>

      {entity === undefined ? (
        <div className="inspector-empty">
          <CircleDot size={20} aria-hidden="true" />
          <p>Use search or a saved item to inspect evidence without leaving the atlas.</p>
          <small>The inspector follows selection until you pin it.</small>
        </div>
      ) : (
        <>
          <div className="entity-identity">
            <span className="entity-type">{entity.type.replace(/([A-Z])/g, ' $1')}</span>
            {repositoryLabel === undefined ? null : <span>{repositoryLabel}</span>}
            <span className="confidence" data-confidence={entity.confidence}>{entity.confidence}</span>
          </div>

          <div className="inspector-tabs" role="tablist" aria-label="Inspector sections">
            {tabs.map((tab) => (
              <button
                className="inspector-tab"
                type="button"
                role="tab"
                key={tab}
                id={`inspector-tab-${tab}`}
                aria-controls={`inspector-panel-${tab}`}
                aria-selected={resolvedTab === tab}
                tabIndex={resolvedTab === tab ? 0 : -1}
                onClick={() => onTabChange(tab)}
                onKeyDown={(event) => onTabKeyDown(event, tab)}
              >
                {tab === 'details' ? <FileText size={14} aria-hidden="true" /> : tab === 'links' ? <Link2 size={14} aria-hidden="true" /> : <Clock3 size={14} aria-hidden="true" />}
                {tabLabels[tab]}
              </button>
            ))}
          </div>

          <div className="inspector-body">
            {resolvedTab === 'details' ? (
              <section
                className="inspector-section"
                role="tabpanel"
                id="inspector-panel-details"
                aria-labelledby="inspector-tab-details"
              >
                {entity.summary === undefined ? null : <p className="entity-summary">{entity.summary}</p>}
                <dl className="fact-list">
                  {identifier === undefined ? null : <><dt>Identifier</dt><dd className="mono">{identifier}</dd></>}
                  {entity.state === undefined ? null : <><dt>State</dt><dd>{entity.state}</dd></>}
                  {entity.timestamp === undefined ? null : <><dt>Updated</dt><dd className="tabular">{formatTimestamp(entity.timestamp)}</dd></>}
                  <dt>Evidence</dt><dd>{entity.confidence === 'confirmed' ? 'Connector-confirmed' : 'Inferred relationship'}</dd>
                </dl>
              </section>
            ) : resolvedTab === 'links' ? (
              <section
                className="inspector-section"
                role="tabpanel"
                id="inspector-panel-links"
                aria-labelledby="inspector-tab-links"
              >
                <div className="inspector-list">
                  {linkGroups.map((group) => (
                    <div className="inspector-link-group" key={`${group.badge}:${group.relation}`}>
                      <div className="inspector-link-group-heading">
                        {group.relation} · {group.badge} · {group.links.length}
                      </div>
                      {group.links.map(({ relationship, entity: linked, direction }) => (
                        <button className="inspector-list-row" type="button" key={relationship.id} onClick={() => onSelectEntity(linked)}>
                          <Link2 size={14} aria-hidden="true" />
                          <span><strong>{linked.label}</strong><small>{direction} · {formatEdgeProvenance(relationship)}</small></span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </section>
            ) : (
              <section
                className="inspector-section"
                role="tabpanel"
                id="inspector-panel-history"
                aria-labelledby="inspector-tab-history"
              >
                <div className="inspector-list">
                  {history.map((item) => (
                    <button className="inspector-list-row" type="button" key={item.id} onClick={() => onSelectEntity(item)}>
                      <Clock3 size={14} aria-hidden="true" />
                      <span><strong>{item.label}</strong><small>{formatTimestamp(item.timestamp)}</small></span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
