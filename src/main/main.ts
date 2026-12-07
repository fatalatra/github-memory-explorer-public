import { app, BrowserWindow, crashReporter, dialog, ipcMain, session, shell } from 'electron';
import type * as Electron from 'electron';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { configureE2eDiagnostics } from './e2e-diagnostics';
import {
  GRAPHIFY_FILE_CHANGED_CHANNEL,
  registerGraphifyDialogHandlers,
  registerIpcHandlers,
  registerRepoDirectoryDialogHandlers,
} from './ipc';
import type { RefreshIpcService } from './ipc';
import { createE2eExternalLinkJournal } from './e2e-external-link-journal';
import {
  installRemoteRequestBlocker,
  resolveBundledSnapshotPath,
  resolveE2eUserDataDirectory,
} from './runtime-policy';
import { createMcpServer, isMcpServerEnabled } from './services/mcp-server';
import { GhRunner } from './services/gh-runner';
import { GithubGateway } from './services/github-gateway';
import { createGraphExportService } from './services/graph-export';
import { createGraphifyImportService } from './services/graphify-import';
import { createNodeGraphifyWatchService } from './services/graphify-watch';
import { RefreshOrchestrator } from './services/refresh-orchestrator';
import { SettingsRepository } from './services/settings-repository';
import { SnapshotRepository } from './services/snapshot-repository';
import { createWindowOptions } from './window-options';
import type { RefreshProgress, RefreshResult, RefreshStage, SnapshotV2 } from '../shared/contracts';

let mainWindow: BrowserWindow | null = null;
let disposeIpc: (() => void) | undefined;
let disposeGraphifyDialog: (() => void) | undefined;
let disposeRepoDirectoryDialog: (() => void) | undefined;
let disposeGraphifyWatch: (() => void) | undefined;
let disposeMcpServer: (() => void) | undefined;

type E2eRecoveryScenario = 'projection-failure-once' | 'invalid-refresh-candidate' | 'empty-first-run';

function e2eRecoveryScenario(): E2eRecoveryScenario | undefined {
  const value = process.env.GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO;
  return value === 'projection-failure-once'
    || value === 'invalid-refresh-candidate'
    || value === 'empty-first-run'
    ? value
    : undefined;
}

function e2eLoadFileOptions(): Electron.LoadFileOptions | undefined {
  if (process.env.GITHUB_MEMORY_EXPLORER_E2E !== '1') return undefined;
  const query: Record<string, string> = {};
  if (process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK === 'manual') {
    query.effectsClock = 'manual';
  }
  const failure = process.env.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE;
  if (failure === 'init' || failure === 'render') query.effectsFailure = failure;
  if (process.env.GITHUB_MEMORY_EXPLORER_E2E_STARTUP_REFRESH === '0') {
    query.startupRefresh = 'disabled';
  }
  const recoveryScenario = e2eRecoveryScenario();
  if (recoveryScenario !== undefined) query.recoveryScenario = recoveryScenario;
  return Object.keys(query).length === 0 ? undefined : { query };
}

function configureE2eUserData(): void {
  if (process.env.GITHUB_MEMORY_EXPLORER_E2E !== '1') return;
  const requested = process.env.GITHUB_MEMORY_EXPLORER_E2E_USER_DATA;
  if (requested === undefined || !path.isAbsolute(requested)) {
    throw new TypeError('E2E userData directory must be an absolute path');
  }
  app.setPath('userData', resolveE2eUserDataDirectory(requested));
}

configureE2eUserData();
configureE2eDiagnostics({
  environment: process.env,
  userDataDirectory: app.getPath('userData'),
  setCrashDumpsPath: (value) => {
    mkdirSync(value, { recursive: true });
    app.setPath('crashDumps', value);
  },
  startCrashReporter: (options) => crashReporter.start(options),
});

interface DeterministicRun {
  cancelled: boolean;
  promise: Promise<RefreshResult>;
}

class DeterministicE2eRefresh implements RefreshIpcService {
  private readonly subscribers = new Set<(progress: RefreshProgress) => void>();
  private active: DeterministicRun | undefined;

  constructor(
    private readonly snapshots: SnapshotRepository,
    private readonly recoveryScenario: E2eRecoveryScenario | undefined,
  ) {}

  run(): Promise<RefreshResult> {
    if (this.active !== undefined) return this.active.promise;
    const active: DeterministicRun = {
      cancelled: false,
      promise: Promise.resolve(undefined as never),
    };
    active.promise = this.execute(active).finally(() => {
      if (this.active === active) this.active = undefined;
    });
    this.active = active;
    return active.promise;
  }

  cancel(): void {
    if (this.active !== undefined) this.active.cancelled = true;
  }

  subscribe(handler: (progress: RefreshProgress) => void): () => void {
    if (typeof handler !== 'function') throw new TypeError('progress handler must be a function');
    this.subscribers.add(handler);
    return () => { this.subscribers.delete(handler); };
  }

  private async execute(active: DeterministicRun): Promise<RefreshResult> {
    const current = await this.snapshots.loadCurrent();
    const stages: readonly RefreshStage[] = [
      'auth', 'repositories', 'metadata', 'trees', 'activity', 'sanitize', 'layouts',
    ];
    for (const stage of stages) {
      this.emit({ stage, completed: 0, total: 1 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (active.cancelled) return this.cancelled(current);
      this.emit({ stage, completed: 1, total: 1 });
    }
    this.emit({ stage: 'promote', completed: 0, total: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (active.cancelled) return this.cancelled(current);
    const snapshot = await this.snapshots.resetBundled();
    this.emit({ stage: 'promote', completed: 1, total: 1 });
    const candidate = this.recoveryScenario === 'invalid-refresh-candidate'
      ? { ...snapshot, entities: snapshot.entities.filter((entity) => entity.type !== 'owner') }
      : snapshot;
    return { status: 'complete', snapshot: candidate };
  }

  private emit(progress: RefreshProgress): void {
    const value = Object.freeze({ ...progress });
    for (const subscriber of [...this.subscribers]) subscriber(value);
  }

  private cancelled(snapshot: SnapshotV2): RefreshResult {
    return { status: 'cancelled', snapshot };
  }
}

function registerDesktopIpc(): void {
  if (disposeIpc !== undefined) return;
  const baseDirectory = app.getPath('userData');
  const snapshots = new SnapshotRepository({
    baseDirectory,
    bundledSnapshotPath: resolveBundledSnapshotPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      mainDirectory: __dirname,
    }),
  });
  const settings = new SettingsRepository({ baseDirectory });
  const useDeterministicServices = process.env.GITHUB_MEMORY_EXPLORER_E2E === '1'
    && process.env.GITHUB_MEMORY_EXPLORER_E2E_SERVICES === '1';
  const refresh: RefreshIpcService = useDeterministicServices
    ? new DeterministicE2eRefresh(snapshots, e2eRecoveryScenario())
    : new RefreshOrchestrator({ gateway: new GithubGateway(new GhRunner()), snapshots });
  // P2.5 watch: after a successful Graphify import, follow that exact file and
  // notify the renderer when an external writer changes it (no auto re-import).
  const graphifyWatch = createNodeGraphifyWatchService((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(GRAPHIFY_FILE_CHANGED_CHANNEL, event);
    }
  });
  disposeGraphifyWatch = () => graphifyWatch.stop();
  disposeIpc = registerIpcHandlers({
    ipcMain,
    snapshots,
    settings,
    refresh,
    graphifyImport: createGraphifyImportService({
      snapshots,
      onImported: (filePath) => graphifyWatch.watch(filePath),
    }),
    // P2.6 git-native export: the same SnapshotRepository backs reads; the
    // service itself validates the target repo before writing `.graphify/`.
    graphifyExport: createGraphExportService({ snapshots }),
    openExternal: useDeterministicServices
      ? createE2eExternalLinkJournal(baseDirectory)
      : (url) => shell.openExternal(url),
    emitProgress: (progress) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('refresh:progress', progress);
      }
    },
  });
  disposeGraphifyDialog = registerGraphifyDialogHandlers(ipcMain, {
    async pickGraphifyJsonFile() {
      const options: Electron.OpenDialogOptions = {
        title: 'Import Graphify graph.json',
        buttonLabel: 'Import',
        properties: ['openFile'],
        filters: [{ name: 'Graphify graph (JSON)', extensions: ['json'] }],
      };
      const result = mainWindow === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(mainWindow, options);
      return result.canceled || result.filePaths.length === 0 ? undefined : result.filePaths[0];
    },
  });
  disposeRepoDirectoryDialog = registerRepoDirectoryDialogHandlers(ipcMain, {
    async pickRepoDirectory() {
      const options: Electron.OpenDialogOptions = {
        title: 'Export graph to repository',
        buttonLabel: 'Export',
        properties: ['openDirectory', 'createDirectory'],
      };
      const result = mainWindow === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(mainWindow, options);
      return result.canceled || result.filePaths.length === 0 ? undefined : result.filePaths[0];
    },
  });

  // Opt-in MCP server (EXPLORER_MCP=1 or --mcp): exposes the current snapshot
  // graph to AI assistants over JSON-RPC 2.0 stdio (newline-delimited JSON).
  // Disabled by default; diagnostics go to stderr, never stdout — the protocol
  // channel must stay clean JSON.
  if (disposeMcpServer === undefined && isMcpServerEnabled(process.env, process.argv)) {
    const server = createMcpServer({
      input: process.stdin,
      output: process.stdout,
      loadSnapshot: () => snapshots.loadCurrent(),
      serverInfo: { name: 'github-memory-explorer', version: app.getVersion() },
      onError: (error) => {
        process.stderr.write(`mcp-server: ${error instanceof Error ? error.message : String(error)}\n`);
      },
    });
    disposeMcpServer = () => server.close();
  }
}

function createMainWindow(): BrowserWindow {
  if (mainWindow !== null) {
    return mainWindow;
  }

  const window = new BrowserWindow(
    createWindowOptions(path.join(__dirname, 'preload.js')),
  );

  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('closed', () => {
    mainWindow = null;
  });

  mainWindow = window;
  void window.loadFile(
    path.join(__dirname, '..', '..', 'dist', 'index.html'),
    e2eLoadFileOptions(),
  );
  return window;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow === null) {
      return;
    }

    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    installRemoteRequestBlocker(session.defaultSession.webRequest, {
      journalDirectory: process.env.GITHUB_MEMORY_EXPLORER_E2E === '1'
        ? app.getPath('userData')
        : undefined,
    });
    registerDesktopIpc();
    createMainWindow();

    app.on('activate', () => {
      createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.once('before-quit', () => {
    disposeIpc?.();
    disposeIpc = undefined;
    disposeGraphifyDialog?.();
    disposeGraphifyDialog = undefined;
    disposeRepoDirectoryDialog?.();
    disposeRepoDirectoryDialog = undefined;
    disposeGraphifyWatch?.();
    disposeGraphifyWatch = undefined;
    disposeMcpServer?.();
    disposeMcpServer = undefined;
  });
}
