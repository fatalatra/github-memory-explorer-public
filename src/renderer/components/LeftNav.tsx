import {
  Boxes,
  Clock3,
  Database,
  GitBranch,
  LayoutDashboard,
  Pin,
  Settings,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import type { Entity, RetrievalStatus } from '../../shared/contracts';
import type { StructuralScope } from '../app/explorer-store';

export interface NavigationEntity {
  entity: Entity;
  count?: number;
  retrieval?: RetrievalStatus;
}

export interface LeftNavProps {
  domains: readonly NavigationEntity[];
  repositories: readonly NavigationEntity[];
  pinned: readonly Entity[];
  recent: readonly Entity[];
  sourceRetrieval: RetrievalStatus;
  activeScope?: StructuralScope;
  collapsed: boolean;
  onOverview: () => void;
  onScopeEntity: (entity: Entity) => void;
  onSelectEntity: (entity: Entity) => void;
  onOpenSourceStatus: () => void;
  onOpenSettings: () => void;
}

interface NavSectionProps {
  id: string;
  label: string;
  icon: LucideIcon;
  children: React.ReactNode;
}

function NavSection({ id, label, icon: Icon, children }: NavSectionProps) {
  return (
    <section className="nav-section" aria-labelledby={id}>
      <h2 id={id}>
        <Icon size={13} aria-hidden="true" />
        <span className="rail-label">{label}</span>
      </h2>
      {children}
    </section>
  );
}

function statusLabel(retrieval: RetrievalStatus | undefined): string | undefined {
  if (retrieval === 'partial') return 'Partial coverage';
  if (retrieval === 'stale') return 'Stale coverage';
  if (retrieval === 'complete') return 'Complete coverage';
  return undefined;
}

function EmptyNavRow({ children }: { children: React.ReactNode }) {
  return <p className="nav-empty rail-label">{children}</p>;
}

export function LeftNav({
  domains,
  repositories,
  pinned,
  recent,
  sourceRetrieval,
  activeScope,
  collapsed,
  onOverview,
  onScopeEntity,
  onSelectEntity,
  onOpenSourceStatus,
  onOpenSettings,
}: LeftNavProps) {
  return (
    <nav
      className="left-nav"
      aria-label="Memory navigation"
      data-collapsed={collapsed || undefined}
    >
      <div className="nav-scroll">
        <button
          type="button"
          className="nav-row nav-overview"
          data-active={activeScope === undefined || undefined}
          aria-current={activeScope === undefined ? 'page' : undefined}
          aria-label="Overview"
          title="Overview"
          onClick={onOverview}
        >
          <LayoutDashboard size={16} aria-hidden="true" />
          <span className="rail-label">Overview</span>
        </button>

        <NavSection id="nav-repositories" label="Repositories" icon={GitBranch}>
          <div className="nav-list">
            {repositories.map(({ entity, count, retrieval }) => {
              const active = activeScope?.kind === 'repository' && activeScope.id === entity.id;
              const coverage = statusLabel(retrieval);
              return (
                <button
                  type="button"
                  className="nav-row"
                  key={entity.id}
                  data-active={active || undefined}
                  aria-current={active ? 'page' : undefined}
                  aria-label={`Scope repository ${entity.label}`}
                  title={`${entity.label}${coverage === undefined ? '' : ` — ${coverage}`}`}
                  onClick={() => onScopeEntity(entity)}
                >
                  <GitBranch size={15} aria-hidden="true" />
                  <span className="nav-row-label rail-label">{entity.label}</span>
                  {count === undefined ? null : <span className="quiet-count rail-label">{count}</span>}
                  {retrieval === 'complete' ? null : (
                    <span className="coverage-dot" data-status={retrieval} aria-label={coverage} />
                  )}
                </button>
              );
            })}
          </div>
        </NavSection>

        <NavSection id="nav-domains" label="Domains" icon={Boxes}>
          <div className="nav-list">
            {domains.map(({ entity, count }) => {
              const active = activeScope?.kind === 'domain' && activeScope.id === entity.id;
              return (
                <button
                  type="button"
                  className="nav-row"
                  key={entity.id}
                  data-active={active || undefined}
                  aria-current={active ? 'page' : undefined}
                  aria-label={`Scope domain ${entity.label}`}
                  title={entity.label}
                  onClick={() => onScopeEntity(entity)}
                >
                  <Boxes size={15} aria-hidden="true" />
                  <span className="nav-row-label rail-label">{entity.label}</span>
                  {count === undefined ? null : <span className="quiet-count rail-label">{count}</span>}
                </button>
              );
            })}
          </div>
        </NavSection>

        <NavSection id="nav-pinned" label="Pinned" icon={Pin}>
          {pinned.length === 0 ? <EmptyNavRow>No saved pins</EmptyNavRow> : (
            <div className="nav-list">
              {pinned.map((entity) => (
                <button
                  type="button"
                  className="nav-row"
                  key={entity.id}
                  aria-label={`Open pinned ${entity.label}`}
                  title={entity.label}
                  onClick={() => onSelectEntity(entity)}
                >
                  <Pin size={14} aria-hidden="true" />
                  <span className="nav-row-label rail-label">{entity.label}</span>
                </button>
              ))}
            </div>
          )}
        </NavSection>

        <NavSection id="nav-recent" label="Recent" icon={Clock3}>
          {recent.length === 0 ? <EmptyNavRow>No recent entities</EmptyNavRow> : (
            <div className="nav-list">
              {recent.map((entity) => (
                <button
                  type="button"
                  className="nav-row"
                  key={entity.id}
                  aria-label={`Open recent ${entity.label}`}
                  title={entity.label}
                  onClick={() => onSelectEntity(entity)}
                >
                  <Clock3 size={14} aria-hidden="true" />
                  <span className="nav-row-label rail-label">{entity.label}</span>
                </button>
              ))}
            </div>
          )}
        </NavSection>
      </div>

      <div className="nav-footer">
        <button
          type="button"
          className="nav-row"
          aria-label="Source status"
          title="Source status"
          onClick={onOpenSourceStatus}
        >
          <Database size={15} aria-hidden="true" />
          <span className="rail-label">Source status</span>
          <span className="source-dot" data-status={sourceRetrieval} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="nav-row"
          aria-label="Settings"
          title="Settings"
          onClick={onOpenSettings}
        >
          <Settings size={15} aria-hidden="true" />
          <span className="rail-label">Settings</span>
        </button>
      </div>
    </nav>
  );
}
