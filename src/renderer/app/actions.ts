import type { Entity, ExplorerState, ProductLayoutName } from '../../shared/contracts';
import { MODE_PRESENTATION_LABELS, PRODUCT_LAYOUTS } from '../graph/mode-visual-language';

export type ExplorerActionGroup = 'go-to' | 'action' | 'view' | 'system';

export type ExplorerActionId =
  | 'overview'
  | `view-${ProductLayoutName}`
  | 'open-global-search'
  | 'open-mode-search'
  | 'open-keyboard-reference'
  | 'open-source-status'
  | 'open-settings'
  | 'reset-bundled'
  | 'import-graphify'
  | 'reimport-graphify'
  | 'export-graph-repo'
  | 'save-pin'
  | 'remove-pin'
  | 'pin-inspector'
  | 'follow-inspector'
  | 'focus'
  | 'show-all'
  | 'reveal-in-navigation'
  | 'clear-temporary-reveal'
  | 'copy-url'
  | 'copy-sha'
  | 'copy-path'
  | 'open-github';

export interface ExplorerAction {
  readonly id: ExplorerActionId;
  readonly label: string;
  readonly group: ExplorerActionGroup;
  readonly shortcut?: string;
  readonly entityId?: string;
}

/**
 * Expert-only palette commands. Quiet mode (Expert commands OFF, the default)
 * hides these from the command palette; the underlying dialogs and hotkeys
 * keep working. Query-mode keywords (`path `, `affected `, …) are gated
 * separately at the palette level.
 */
const EXPERT_ACTION_IDS: ReadonlySet<ExplorerActionId> = new Set<ExplorerActionId>([
  'open-keyboard-reference',
  'reset-bundled',
  'reimport-graphify',
  'export-graph-repo',
]);

export function isExpertAction(id: ExplorerActionId): boolean {
  return EXPERT_ACTION_IDS.has(id);
}

function action(
  id: ExplorerActionId,
  label: string,
  group: ExplorerActionGroup,
  shortcut?: string,
  entityId?: string,
): ExplorerAction {
  const value: ExplorerAction = { id, label, group };
  if (shortcut !== undefined) (value as { shortcut?: string }).shortcut = shortcut;
  if (entityId !== undefined) (value as { entityId?: string }).entityId = entityId;
  return Object.freeze(value);
}

function hasNavigationAnchor(entity: Entity): boolean {
  return entity.type === 'domain'
    || entity.type === 'repository'
    || entity.repositoryId !== undefined
    || entity.domainId !== undefined;
}

export interface AvailableActionsOptions {
  /**
   * Absolute path of the last successful Graphify import, when known (P2.5).
   * The re-import action stays hidden until a path exists.
   */
  readonly graphifyReimportPath?: string;
  /**
   * Expert commands toggle. When `false`, expert-only commands (graph export,
   * re-import, reset to bundled snapshot, keyboard reference) are filtered
   * out. When omitted, the full list is returned so long-standing callers
   * keep their behavior; the app always passes the persisted setting.
   */
  readonly expertCommands?: boolean;
}

export function getAvailableActions(
  state: Readonly<ExplorerState>,
  entities: readonly Entity[],
  options: AvailableActionsOptions = {},
): readonly ExplorerAction[] {
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const selected = state.selectedEntityId === undefined
    ? undefined
    : entityById.get(state.selectedEntityId);
  const inspectorEntity = state.inspectorEntityId === undefined
    ? undefined
    : entityById.get(state.inspectorEntityId);
  const actions: ExplorerAction[] = [
    action('overview', 'Overview', 'go-to'),
    action('open-global-search', 'Search or command', 'system', 'Ctrl+K'),
    action('open-mode-search', 'Search this view', 'system', 'Ctrl+F'),
    action('open-keyboard-reference', 'Keyboard reference', 'system', '?'),
    action('open-source-status', 'Source status', 'system'),
    action('open-settings', 'Settings', 'system'),
    action('reset-bundled', 'Reset to bundled snapshot', 'system'),
    action('import-graphify', 'Import Graphify graph.json…', 'system'),
    action('export-graph-repo', 'Export graph to repo (.graphify)', 'system'),
  ];

  if (options.graphifyReimportPath !== undefined) {
    actions.push(action('reimport-graphify', 'Re-import Graphify graph', 'system'));
  }

  for (const mode of PRODUCT_LAYOUTS) {
    if (mode !== state.mode) {
      actions.push(action(`view-${mode}`, `Switch to ${MODE_PRESENTATION_LABELS[mode]}`, 'view'));
    }
  }

  if (selected !== undefined) {
    const isSaved = state.savedPinIds.includes(selected.id);
    actions.push(action(
      isSaved ? 'remove-pin' : 'save-pin',
      isSaved ? 'Remove saved pin' : 'Save pin',
      'action',
      undefined,
      selected.id,
    ));
    actions.push(action('focus', 'Focus neighborhood', 'action', 'F', selected.id));
    if (hasNavigationAnchor(selected)) {
      actions.push(action(
        'reveal-in-navigation',
        'Reveal in navigation',
        'action',
        undefined,
        selected.id,
      ));
    }
    if (selected.url !== undefined) {
      actions.push(action('copy-url', 'Copy GitHub URL', 'action', undefined, selected.id));
      actions.push(action('open-github', 'Open on GitHub', 'action', 'Ctrl+Enter', selected.id));
    }
    if (selected.sha !== undefined) {
      actions.push(action('copy-sha', 'Copy SHA', 'action', undefined, selected.id));
    }
    if (selected.path !== undefined) {
      actions.push(action('copy-path', 'Copy path', 'action', undefined, selected.id));
    }
  }

  if (state.inspectorMode === 'pinned') {
    actions.push(action('follow-inspector', 'Follow selection in inspector', 'action'));
  } else if (inspectorEntity !== undefined) {
    actions.push(action(
      'pin-inspector',
      'Pin inspector',
      'action',
      undefined,
      inspectorEntity.id,
    ));
  }

  if (state.focusDepth !== 1) {
    actions.push(action('show-all', 'Show all', 'action', 'Escape'));
  }
  if (state.temporaryRevealEntityId !== undefined) {
    actions.push(action('clear-temporary-reveal', 'Clear temporary reveal', 'action', 'Escape'));
  }
  const visible = options.expertCommands === false
    ? actions.filter((item) => !isExpertAction(item.id))
    : actions;
  return Object.freeze(visible);
}
