import { _electron as electron, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { buildE2eLaunchEnvironment } from '../../src/main/e2e-diagnostics';
import { e2eExternalLinkJournalPath } from '../../src/main/e2e-external-link-journal';

const E2E_USER_DATA_PREFIX = 'github-memory-explorer-e2e-';

export interface LaunchBuiltAppOptions {
  readonly appRoot?: string;
  readonly userDataDirectory?: string;
  readonly cleanupUserData?: boolean;
  readonly deterministicServices?: boolean;
  readonly startupRefresh?: boolean;
  readonly effectsClock?: 'realtime' | 'manual';
  readonly effectsFailure?: 'none' | 'init' | 'render';
  readonly recoveryScenario?: 'projection-failure-once' | 'invalid-refresh-candidate' | 'empty-first-run';
  readonly deviceScaleFactor?: 1 | 1.25 | 1.5;
  readonly launchElectron?: (
    options: Parameters<typeof electron.launch>[0],
  ) => Promise<ElectronApplication>;
}

export interface LaunchedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userDataDirectory: string;
  readonly cleanupUserData: boolean;
}

export class E2eInitializationError extends Error {
  readonly userDataDirectory: string;

  constructor(userDataDirectory: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Electron initialization failed: ${detail}; E2E profile preserved at ${userDataDirectory}`, {
      cause,
    });
    this.name = 'E2eInitializationError';
    this.userDataDirectory = userDataDirectory;
  }
}

function validatedE2eUserDataDirectory(value: string): string {
  if (!isAbsolute(value)) throw new TypeError('E2E userData directory must be absolute');
  const resolved = resolve(value);
  const temporaryRoot = resolve(tmpdir());
  const fromTemporaryRoot = relative(temporaryRoot, resolved);
  if (fromTemporaryRoot === ''
    || fromTemporaryRoot.startsWith('..')
    || isAbsolute(fromTemporaryRoot)
    || !basename(resolved).startsWith(E2E_USER_DATA_PREFIX)) {
    throw new TypeError('E2E userData directory must be an isolated OS-temp directory');
  }
  return resolved;
}

export async function createE2eUserDataDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), E2E_USER_DATA_PREFIX));
}

export async function removeE2eUserDataDirectory(value: string): Promise<void> {
  const directory = validatedE2eUserDataDirectory(value);
  await rm(directory, { recursive: true, force: true });
}

export async function seedE2eSnapshots(
  value: string,
  snapshots: { readonly current: SnapshotV2; readonly previous?: SnapshotV2 },
): Promise<void> {
  const directory = validatedE2eUserDataDirectory(value);
  const snapshotDirectory = join(directory, 'snapshots');
  await mkdir(snapshotDirectory, { recursive: true });
  await writeFile(
    join(snapshotDirectory, 'current.json'),
    `${JSON.stringify(snapshots.current, null, 2)}\n`,
    'utf8',
  );
  if (snapshots.previous !== undefined) {
    await writeFile(
      join(snapshotDirectory, 'previous.json'),
      `${JSON.stringify(snapshots.previous, null, 2)}\n`,
      'utf8',
    );
  }
}

export async function readE2eExternalLinks(value: string): Promise<readonly string[]> {
  const directory = validatedE2eUserDataDirectory(value);
  let contents: string;
  try {
    contents = await readFile(e2eExternalLinkJournalPath(directory), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return contents
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as string);
}

export async function assertBuiltAppArtifacts(appRoot: string): Promise<void> {
  const mainEntry = resolve(appRoot, 'dist-electron', 'main', 'main.js');
  const rendererEntry = resolve(appRoot, 'dist', 'index.html');
  await Promise.all([access(mainEntry), access(rendererEntry)]).catch(() => {
    throw new Error('Built Electron artifacts are missing. Run npm run build before launching packaged E2E tests.');
  });
}

export async function launchBuiltApp(options: LaunchBuiltAppOptions = {}): Promise<LaunchedApp> {
  const appRoot = resolve(options.appRoot ?? process.cwd());
  await assertBuiltAppArtifacts(appRoot);
  const created = options.userDataDirectory === undefined;
  const userDataDirectory = validatedE2eUserDataDirectory(
    options.userDataDirectory ?? await createE2eUserDataDirectory(),
  );
  const cleanupUserData = options.cleanupUserData ?? created;
  await mkdir(userDataDirectory, { recursive: true });
  let app: ElectronApplication | undefined;
  try {
    const launchElectron = options.launchElectron ?? ((launchOptions) => electron.launch(launchOptions));
    const launchEnvironment = buildE2eLaunchEnvironment({
      inheritedEnvironment: process.env,
      userDataDirectory,
      deterministicServices: options.deterministicServices !== false,
      startupRefresh: options.startupRefresh,
    });
    delete launchEnvironment.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK;
    delete launchEnvironment.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE;
    if (options.effectsClock === 'manual') {
      launchEnvironment.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK = 'manual';
    }
    if (options.effectsFailure === 'init' || options.effectsFailure === 'render') {
      launchEnvironment.GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_FAILURE = options.effectsFailure;
    }
    if (options.recoveryScenario !== undefined) {
      launchEnvironment.GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO = options.recoveryScenario;
    }
    const scaleArgument = options.deviceScaleFactor === undefined
      ? []
      : [`--force-device-scale-factor=${options.deviceScaleFactor}`];
    app = await launchElectron({
      args: ['.', ...scaleArgument],
      cwd: appRoot,
      env: launchEnvironment,
    });
    const page = await app.firstWindow();
    if (options.deviceScaleFactor !== undefined) {
      await expect.poll(() => page.evaluate(() => window.devicePixelRatio))
        .toBe(options.deviceScaleFactor);
    }
    const root = page.getByTestId('github-memory-explorer');
    await root.waitFor();
    await expect(root).toHaveAttribute('data-snapshot-interactive', 'true');
    return { app, page, userDataDirectory, cleanupUserData };
  } catch (error) {
    await app?.close().catch(() => undefined);
    throw new E2eInitializationError(userDataDirectory, error);
  }
}

export async function advanceEffectsClock(page: Page, now: number): Promise<void> {
  await page.evaluate((timestamp) => {
    window.dispatchEvent(new CustomEvent('gme:e2e-effects-clock', {
      detail: { now: timestamp },
    }));
  }, now);
}

export async function advanceEffectsTransition(
  page: Page,
  start: number,
  terminal: number,
): Promise<void> {
  for (let now = start; now < terminal; now += 16) await advanceEffectsClock(page, now);
  await advanceEffectsClock(page, terminal);
}

export async function closeBuiltApp(value: LaunchedApp): Promise<void> {
  try {
    await value.app.close();
  } finally {
    if (value.cleanupUserData) await removeE2eUserDataDirectory(value.userDataDirectory);
  }
}

export async function retryElectronEvaluate<T>(operation: () => Promise<T>): Promise<T> {
  let captured: T | undefined;
  let completed = false;
  await expect.poll(async () => {
    try {
      captured = await operation();
      completed = true;
      return true;
    } catch (error) {
      if (!String(error).includes('Execution context was destroyed')) throw error;
      return false;
    }
  }, { timeout: 5_000 }).toBe(true);
  if (!completed) throw new Error('Electron evaluation did not complete');
  return captured as T;
}

export async function expandNodeBrowser(page: Page): Promise<void> {
  const browser = page.locator('[data-node-browser]');
  if (await browser.getAttribute('open') === null) await browser.locator('summary').click();
  await expect(browser).toHaveAttribute('open', '');
}
