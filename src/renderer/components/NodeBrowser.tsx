import {
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement,
  type SyntheticEvent,
} from 'react';

import type { Entity, EntityType } from '../../shared/contracts';
import { orderBrowserEntities, partitionInternalEntities } from './node-browser-model';

export interface NodeBrowserProps {
  readonly entities: readonly Entity[];
  readonly selectedEntityId?: string;
  readonly onSelectEntity: (entityId: string) => void;
  readonly onHoverEntity?: (entityId: string | undefined) => void;
}

/** Hard cap for mounted rows when open — full snapshot can be 6k+ entities. */
const MAX_RENDERED_ENTITIES = 250;

const panelStyle: CSSProperties = Object.freeze({
  width: 'min(300px, calc(100vw - 40px))',
  maxHeight: 'min(260px, 55vh)',
  overflow: 'hidden',
  padding: '8px',
  border: '1px solid var(--border)',
  borderRadius: '10px',
  background: 'var(--raised)',
  boxShadow: 'var(--shadow-modal)',
});

const listStyle: CSSProperties = Object.freeze({
  display: 'grid',
  gap: '2px',
  maxHeight: 'min(210px, calc(55vh - 76px))',
  margin: '8px 0 0',
  padding: 0,
  listStyle: 'none',
  overflowX: 'hidden',
  overflowY: 'auto',
});

const buttonStyle: CSSProperties = Object.freeze({
  width: '100%',
  minHeight: '32px',
  minWidth: 0,
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 8px',
  border: 0,
  borderRadius: '6px',
  background: 'transparent',
  color: 'inherit',
  textAlign: 'left',
  overflow: 'hidden',
});

const labelStyle: CSSProperties = Object.freeze({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

const typeStyle: CSSProperties = Object.freeze({
  color: 'var(--secondary)',
  whiteSpace: 'nowrap',
});

const noteStyle: CSSProperties = Object.freeze({
  margin: '6px 0 0',
  color: 'var(--secondary)',
  fontSize: '0.75rem',
});

const internalToggleStyle: CSSProperties = Object.freeze({
  margin: '6px 0 0',
  padding: '2px 0',
  border: 0,
  background: 'transparent',
  color: 'var(--secondary)',
  fontSize: '0.75rem',
  textAlign: 'left',
  cursor: 'pointer',
});

const TYPE_LABELS: Readonly<Record<EntityType, string>> = Object.freeze({
  owner: 'Owner',
  domain: 'Domain',
  repository: 'Repository',
  module: 'Module',
  artifact: 'Artifact',
  file: 'File',
  commit: 'Commit',
  issue: 'Issue',
  pullRequest: 'Pull request',
  activityBucket: 'Activity',
});

function entityLabel(entity: Entity): string {
  return `${entity.label} ${entity.type}`;
}

function visibleSlice(
  entities: readonly Entity[],
  selectedEntityId: string | undefined,
): readonly Entity[] {
  if (entities.length <= MAX_RENDERED_ENTITIES) return entities;
  const head = entities.slice(0, MAX_RENDERED_ENTITIES);
  if (selectedEntityId === undefined) return head;
  if (head.some((entity) => entity.id === selectedEntityId)) return head;
  const selected = entities.find((entity) => entity.id === selectedEntityId);
  if (selected === undefined) return head;
  return Object.freeze([...head.slice(0, MAX_RENDERED_ENTITIES - 1), selected]);
}

export function NodeBrowser({
  entities,
  selectedEntityId,
  onSelectEntity,
  onHoverEntity,
}: NodeBrowserProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [showInternal, setShowInternal] = useState(false);
  const { regular, internal } = useMemo(() => partitionInternalEntities(entities), [entities]);
  const ordered = useMemo(
    () => orderBrowserEntities(showInternal ? [...regular, ...internal] : regular),
    [regular, internal, showInternal],
  );
  const rendered = useMemo(
    () => (open ? visibleSlice(ordered, selectedEntityId) : []),
    [ordered, open, selectedEntityId],
  );
  const truncated = open && ordered.length > rendered.length;

  return (
    <details
      style={panelStyle}
      data-node-browser="true"
      onToggle={(event: SyntheticEvent<HTMLDetailsElement>) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) onHoverEntity?.(undefined);
      }}
    >
      <summary>Node browser · {ordered.length}</summary>
      {!open ? null : ordered.length === 0 ? (
        <p>No searchable entities in this view.</p>
      ) : (
        <>
          <ul style={listStyle} aria-label="Node browser entities">
            {rendered.map((entity) => {
              const selected = entity.id === selectedEntityId;
              return (
                <li key={entity.id} data-entity-id={entity.id} data-selected={selected || undefined}>
                  <button
                    style={buttonStyle}
                    type="button"
                    aria-label={entityLabel(entity)}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelectEntity(entity.id)}
                    onPointerEnter={() => onHoverEntity?.(entity.id)}
                    onPointerLeave={() => onHoverEntity?.(undefined)}
                  >
                    <strong style={labelStyle} title={entity.label}>{entity.label}</strong>
                    <small style={typeStyle}>{TYPE_LABELS[entity.type]}</small>
                  </button>
                </li>
              );
            })}
          </ul>
          {internal.length > 0 ? (
            <button
              style={internalToggleStyle}
              type="button"
              aria-pressed={showInternal}
              onClick={() => setShowInternal((current) => !current)}
            >
              {showInternal
                ? `Hide internal nodes (${internal.length})`
                : `Show internal nodes (${internal.length})`}
            </button>
          ) : null}
          {truncated ? (
            <p style={noteStyle}>
              Showing {rendered.length} of {ordered.length}. Narrow scope or search to see the rest.
            </p>
          ) : null}
        </>
      )}
    </details>
  );
}
