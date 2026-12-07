import path from 'node:path';

import type {
  GraphExportStats,
  PersistedSettings,
  RefreshProgress,
  RefreshResult,
  SnapshotV2,
} from '../shared/contracts';
import type { GraphifyImportStats } from './services/graphify-import';

export const REGISTERED_INVOKE_CHANNELS = Object.freeze([
  'snapshot:load',
  'refresh:start',
  'refresh:cancel',
  'github:open',
  'settings:load',
  'settings:save',
  'snapshot:restore-previous',
  'snapshot:reset-bundled',
  'snapshot:import-graphify',
  'snapshot:export-graphify',
] as const);

export type RegisteredInvokeChannel = typeof REGISTERED_INVOKE_CHANNELS[number];

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

export interface IpcMainRegistrar {
  handle(channel: string, handler: InvokeHandler): void;
  removeHandler(channel: string): void;
}

export interface SnapshotIpcRepository {
  loadCurrent(): Promise<SnapshotV2>;
  restorePrevious(): Promise<SnapshotV2>;
  resetBundled(): Promise<SnapshotV2>;
}

export interface RefreshIpcService {
  run(): Promise<RefreshResult>;
  cancel(): void;
  subscribe(handler: (progress: RefreshProgress) => void): () => void;
}

export interface SettingsIpcRepository {
  load(): Promise<PersistedSettings>;
  save(value: PersistedSettings): Promise<void>;
}

export interface GraphifyImportIpcService {
  importFromFile(filePath: string): Promise<GraphifyImportStats>;
}

export interface GraphExportIpcService {
  exportToRepo(repoPath: string): Promise<GraphExportStats>;
}

export interface RegisterIpcHandlersOptions {
  readonly ipcMain: IpcMainRegistrar;
  readonly snapshots: SnapshotIpcRepository;
  readonly refresh: RefreshIpcService;
  readonly settings: SettingsIpcRepository;
  readonly graphifyImport: GraphifyImportIpcService;
  readonly graphifyExport: GraphExportIpcService;
  readonly openExternal: (url: string) => Promise<void>;
  readonly emitProgress: (progress: RefreshProgress) => void;
}

const PIN_ID = /^(?:owner|domain|repository|module|artifact|file|commit|issue|pullRequest|activityBucket):[a-f0-9]{20}$/u;
const GITHUB_ENTITY_PATH = /^\/fatalatra\/[A-Za-z0-9._-]{1,100}(?:\/(?:commit\/[a-f0-9]{7,64}|issues\/[1-9][0-9]*|pull\/[1-9][0-9]*))?$/u;
const SETTINGS_KEYS = Object.freeze([
  'savedPinIds',
  'inspectorMode',
  'panelWidths',
  'collapsedPanels',
  'density',
  'effectsQuality',
  'reducedMotion',
  'expertCommands',
  'lastMode',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return keys.length === sortedExpected.length
    && keys.every((key, index) => key === sortedExpected[index]);
}

function assertNoArguments(channel: RegisteredInvokeChannel, args: readonly unknown[]): void {
  if (args.length !== 0) throw new TypeError(`${channel} does not accept arguments`);
}

function assertOneArgument(channel: RegisteredInvokeChannel, args: readonly unknown[]): unknown {
  if (args.length !== 1) throw new TypeError(`${channel} accepts exactly one argument`);
  return args[0];
}

function assertGithubUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500) {
    throw new TypeError('GitHub URL must be an allowed fatalatra entity URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError('GitHub URL must be an allowed fatalatra entity URL');
  }
  const valid = value.startsWith('https://github.com/')
    && parsed.protocol === 'https:'
    && parsed.hostname === 'github.com'
    && parsed.port === ''
    && parsed.username === ''
    && parsed.password === ''
    && parsed.search === ''
    && parsed.hash === ''
    && GITHUB_ENTITY_PATH.test(parsed.pathname);
  if (!valid) throw new TypeError('GitHub URL must be an allowed fatalatra entity URL');
  return parsed.toString();
}

function assertGraphifyImportPath(value: unknown): string {
  const valid = typeof value === 'string'
    && value.length > 0
    && value.length <= 500
    && !/[\u0000-\u001f\u007f]/u.test(value)
    && path.isAbsolute(value)
    && value.toLowerCase().endsWith('.json');
  if (!valid) {
    throw new TypeError('graphify import path must be an absolute path to a .json file');
  }
  return value;
}

/** Same control-character gate as the C0/DEL regex above, escape-free. */
function hasControlCharacters(value: string): boolean {
  return [...value].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  });
}

/**
 * Export target validation (P2.6), mirroring assertGraphifyImportPath minus
 * the extension rule: the picker returns a repository DIRECTORY, and the
 * export service re-checks existence/.git before writing anything.
 */
function assertAbsoluteRepoPath(value: unknown): string {
  const valid = typeof value === 'string'
    && value.length > 0
    && value.length <= 500
    && !hasControlCharacters(value)
    && path.isAbsolute(value);
  if (!valid) {
    throw new TypeError('repo path must be an absolute path');
  }
  return value;
}

function assertSettings(value: unknown): PersistedSettings {
  if (!isPlainRecord(value) || !hasExactKeys(value, SETTINGS_KEYS)) {
    throw new TypeError('settings must contain the exact persisted settings fields');
  }
  const panelWidths = value.panelWidths;
  const collapsedPanels = value.collapsedPanels;
  const savedPinIds = value.savedPinIds;
  const valid = Array.isArray(savedPinIds)
    && savedPinIds.length <= 1_000
    && savedPinIds.every((id) => typeof id === 'string' && PIN_ID.test(id))
    && new Set(savedPinIds).size === savedPinIds.length
    && (value.inspectorMode === 'follow' || value.inspectorMode === 'pinned')
    && isPlainRecord(panelWidths)
    && hasExactKeys(panelWidths, ['left', 'right'])
    && Number.isSafeInteger(panelWidths.left)
    && Number.isSafeInteger(panelWidths.right)
    && (panelWidths.left as number) >= 160
    && (panelWidths.left as number) <= 800
    && (panelWidths.right as number) >= 160
    && (panelWidths.right as number) <= 800
    && isPlainRecord(collapsedPanels)
    && hasExactKeys(collapsedPanels, ['left', 'right'])
    && typeof collapsedPanels.left === 'boolean'
    && typeof collapsedPanels.right === 'boolean'
    && (value.density === 'compact' || value.density === 'comfortable')
    && (value.effectsQuality === 'auto' || value.effectsQuality === 'ultra')
    && typeof value.reducedMotion === 'boolean'
    && typeof value.expertCommands === 'boolean'
    && (value.lastMode === 'galaxy' || value.lastMode === 'blueprint');
  if (!valid) throw new TypeError('settings value is invalid');
  return value as unknown as PersistedSettings;
}

export const GRAPHIFY_PICK_DIALOG_CHANNEL = 'dialog:pick-graphify-json';

/**
 * Main→renderer push channel (P2.5): the watched Graphify graph file changed
 * on disk. Payload is `GraphifyFileChangedEvent` from shared/contracts; the
 * preload hardcodes the same literal, mirroring `refresh:progress`.
 */
export const GRAPHIFY_FILE_CHANGED_CHANNEL = 'graphify:file-changed';

export interface GraphifyFilePicker {
  /** Resolves to the chosen absolute path, or `undefined` on cancel. */
  pickGraphifyJsonFile(): Promise<string | undefined>;
}

/**
 * The open-file dialog channel is registered separately from
 * REGISTERED_INVOKE_CHANNELS: that allowlist is a frozen public contract
 * (asserted verbatim by tests), while the dialog is main-process UI glue.
 */
export function registerGraphifyDialogHandlers(
  ipcMain: IpcMainRegistrar,
  picker: GraphifyFilePicker,
): () => void {
  ipcMain.handle(GRAPHIFY_PICK_DIALOG_CHANNEL, (_event: unknown, ...args: unknown[]) => {
    if (args.length !== 0) {
      throw new TypeError(`${GRAPHIFY_PICK_DIALOG_CHANNEL} does not accept arguments`);
    }
    return picker.pickGraphifyJsonFile();
  });
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    ipcMain.removeHandler(GRAPHIFY_PICK_DIALOG_CHANNEL);
  };
}

export const REPO_DIRECTORY_PICK_DIALOG_CHANNEL = 'dialog:pick-repo-directory';

export interface RepoDirectoryPicker {
  /** Resolves to the chosen absolute path, or `undefined` on cancel. */
  pickRepoDirectory(): Promise<string | undefined>;
}

/**
 * Export target directory dialog (P2.6). Registered separately from
 * REGISTERED_INVOKE_CHANNELS for the same reason as the Graphify picker:
 * the frozen allowlist is a public contract, the dialog is main-process UI
 * glue.
 */
export function registerRepoDirectoryDialogHandlers(
  ipcMain: IpcMainRegistrar,
  picker: RepoDirectoryPicker,
): () => void {
  ipcMain.handle(REPO_DIRECTORY_PICK_DIALOG_CHANNEL, (_event: unknown, ...args: unknown[]) => {
    if (args.length !== 0) {
      throw new TypeError(`${REPO_DIRECTORY_PICK_DIALOG_CHANNEL} does not accept arguments`);
    }
    return picker.pickRepoDirectory();
  });
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    ipcMain.removeHandler(REPO_DIRECTORY_PICK_DIALOG_CHANNEL);
  };
}

export function registeredInvokeChannels(): RegisteredInvokeChannel[] {
  return [...REGISTERED_INVOKE_CHANNELS];
}

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): () => void {
  const handlers: Record<RegisteredInvokeChannel, InvokeHandler> = {
    'snapshot:load': (_event, ...args) => {
      assertNoArguments('snapshot:load', args);
      return options.snapshots.loadCurrent();
    },
    'refresh:start': (_event, ...args) => {
      assertNoArguments('refresh:start', args);
      return options.refresh.run();
    },
    'refresh:cancel': (_event, ...args) => {
      assertNoArguments('refresh:cancel', args);
      options.refresh.cancel();
    },
    'github:open': (_event, ...args) => options.openExternal(
      assertGithubUrl(assertOneArgument('github:open', args)),
    ),
    'settings:load': (_event, ...args) => {
      assertNoArguments('settings:load', args);
      return options.settings.load();
    },
    'settings:save': (_event, ...args) => options.settings.save(
      assertSettings(assertOneArgument('settings:save', args)),
    ),
    'snapshot:restore-previous': (_event, ...args) => {
      assertNoArguments('snapshot:restore-previous', args);
      return options.snapshots.restorePrevious();
    },
    'snapshot:reset-bundled': (_event, ...args) => {
      assertNoArguments('snapshot:reset-bundled', args);
      return options.snapshots.resetBundled();
    },
    'snapshot:import-graphify': (_event, ...args) => options.graphifyImport.importFromFile(
      assertGraphifyImportPath(assertOneArgument('snapshot:import-graphify', args)),
    ),
    'snapshot:export-graphify': (_event, ...args) => options.graphifyExport.exportToRepo(
      assertAbsoluteRepoPath(assertOneArgument('snapshot:export-graphify', args)),
    ),
  };

  for (const channel of REGISTERED_INVOKE_CHANNELS) {
    options.ipcMain.handle(channel, handlers[channel]);
  }
  const unsubscribe = options.refresh.subscribe((progress) => options.emitProgress(progress));
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    unsubscribe();
    for (const channel of REGISTERED_INVOKE_CHANNELS) options.ipcMain.removeHandler(channel);
  };
}
