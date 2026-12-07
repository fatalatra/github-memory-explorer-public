import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { listPackage } = require('@electron/asar');

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptDirectory, '..');
const outputRoot = resolve(appRoot, '..', '..', 'outputs', 'github-memory-explorer-v2');
const installer = join(outputRoot, 'GitHub Memory Explorer Setup.exe');
const portableDirectory = join(outputRoot, 'win-unpacked');
const portableZip = join(outputRoot, 'GitHub-Memory-Explorer-Portable.zip');
const readme = join(appRoot, 'README-RU.md');
const notices = join(appRoot, 'THIRD_PARTY_NOTICES.txt');
const hashFile = join(outputRoot, 'SHA256SUMS.txt');
const packagedExecutable = join(portableDirectory, 'GitHub Memory Explorer.exe');
const packagedAsar = join(portableDirectory, 'resources', 'app.asar');
const packagedBaseline = join(portableDirectory, 'resources', 'baseline-v2.json');
const packagedReadme = join(portableDirectory, 'README-RU.md');
const packagedNotices = join(portableDirectory, 'THIRD_PARTY_NOTICES.txt');
const packagedElectronLicense = join(portableDirectory, 'LICENSE.electron.txt');
const packagedChromiumLicenses = join(portableDirectory, 'LICENSES.chromium.html');
const portableInspectionScript = join(scriptDirectory, 'verify-portable-zip.ps1');

async function isNonEmptyFile(path) {
  try {
    const details = await stat(path);
    return details.isFile() && details.size > 0;
  } catch {
    return false;
  }
}

async function isNonEmptyDirectory(path) {
  try {
    const details = await stat(path);
    return details.isDirectory() && (await readdir(path)).length > 0;
  } catch {
    return false;
  }
}

async function sha256(path) {
  const hash = createHash('sha256');
  const input = createReadStream(path);
  for await (const chunk of input) hash.update(chunk);
  return hash.digest('hex');
}

function parseHashes(contents) {
  const entries = new Map();
  for (const [index, rawLine] of contents.split(/\r?\n/u).entries()) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = /^([a-f\d]{64})\s+\*?(.+)$/iu.exec(line);
    if (match === null) throw new Error(`Invalid SHA256SUMS line ${index + 1}`);
    const filename = basename(match[2].trim());
    if (entries.has(filename)) throw new Error(`Duplicate SHA256SUMS entry: ${filename}`);
    entries.set(filename, match[1].toLowerCase());
  }
  return entries;
}

async function verifyHashes() {
  const expected = parseHashes(await readFile(hashFile, 'utf8'));
  for (const artifact of [installer, portableZip]) {
    const filename = basename(artifact);
    const recorded = expected.get(filename);
    if (recorded === undefined) throw new Error(`SHA256SUMS is missing ${filename}`);
    const actual = await sha256(artifact);
    if (recorded !== actual) throw new Error(`SHA-256 mismatch for ${filename}`);
  }
}

async function verifyPortableZip() {
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('pwsh.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-File', portableInspectionScript,
      '-SourceDirectory', portableDirectory,
      '-ZipPath', portableZip,
    ], {
      cwd: appRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const appendBounded = (current, chunk) => `${current}${String(chunk)}`.slice(-65_536);
    child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
    child.once('error', rejectPromise);
    child.once('close', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Portable ZIP inspection failed (${code}): ${stderr.trim() || stdout.trim()}`));
        return;
      }
      if (!stdout.includes('PORTABLE ZIP VERIFY PASS')) {
        rejectPromise(new Error('Portable ZIP inspector exited without its PASS marker'));
        return;
      }
      resolvePromise();
    });
  });
}

function parseNetworkAttemptJournal(contents) {
  const value = JSON.parse(contents);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Network-attempt journal is not an object');
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'blockedRemoteRequestAttempts') {
    throw new Error('Network-attempt journal contains unexpected fields');
  }
  const count = value.blockedRemoteRequestAttempts;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Network-attempt journal count is invalid');
  }
  return count;
}

async function verifyPackagedLaunch() {
  const { _electron: electron } = await import('@playwright/test');
  const userDataDirectory = await mkdtemp(join(tmpdir(), 'github-memory-explorer-e2e-package-verify-'));
  const networkJournal = join(userDataDirectory, 'e2e-network-attempt-count.json');
  let app;
  try {
    app = await electron.launch({
      executablePath: packagedExecutable,
      cwd: portableDirectory,
      env: {
        ...process.env,
        GITHUB_MEMORY_EXPLORER_E2E: '1',
        GITHUB_MEMORY_EXPLORER_E2E_USER_DATA: userDataDirectory,
        GITHUB_MEMORY_EXPLORER_E2E_SERVICES: '1',
      },
    });
    const page = await app.firstWindow();
    await page.locator('[data-testid="github-memory-explorer"]').waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-testid="github-memory-explorer"]')
        ?.getAttribute('data-effects-status');
      return status === 'ready' || status === 'fallback' || status === 'disabled';
    }, undefined, { timeout: 5_000 });
    const terminalEffectsStatus = await page.getByTestId('github-memory-explorer')
      .getAttribute('data-effects-status');
    if (terminalEffectsStatus === 'initializing') {
      throw new Error('Packaged effects remained indefinitely initializing');
    }
    const boundaries = await page.evaluate(() => ({
      graphCount: document.querySelectorAll('.github-memory-graph').length,
      effectsBoundaryCount: document.querySelectorAll('[data-gme-effects-canvas="true"]').length,
    }));
    if (boundaries.graphCount !== 1 || boundaries.effectsBoundaryCount !== 1) {
      throw new Error(`Expected exactly one graph and one effects boundary: ${JSON.stringify(boundaries)}`);
    }
    await page.waitForTimeout(750);
    const blockedRemoteRequestAttempts = parseNetworkAttemptJournal(
      await readFile(networkJournal, 'utf8'),
    );
    const resourceRequestCount = await page.evaluate(() => performance
      .getEntriesByType('resource')
      .filter((entry) => /^https?:\/\//u.test(entry.name)).length);
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    if (windows !== 1) throw new Error(`Packaged app opened ${windows} BrowserWindows; expected exactly one`);
    if (blockedRemoteRequestAttempts !== 0) {
      throw new Error(`Main-process policy blocked ${blockedRemoteRequestAttempts} startup network attempt(s)`);
    }
    if (resourceRequestCount !== 0) {
      throw new Error(`Renderer recorded ${resourceRequestCount} startup HTTP(S) resource attempt(s)`);
    }
  } finally {
    await app?.close().catch(() => undefined);
    await rm(userDataDirectory, { recursive: true, force: true });
  }
}

function verifyPackagedPixi() {
  const inventory = listPackage(packagedAsar).map((entry) => entry.replaceAll('\\', '/'));
  if (!inventory.some((entry) => entry.includes('node_modules/pixi.js'))) {
    throw new Error('Local node_modules/pixi.js is missing from packaged ASAR');
  }
}

const requirements = [
  ['installer', () => isNonEmptyFile(installer), installer],
  ['portable directory', () => isNonEmptyDirectory(portableDirectory), portableDirectory],
  ['portable ZIP', () => isNonEmptyFile(portableZip), portableZip],
  ['README', () => isNonEmptyFile(readme), readme],
  ['third-party notices', () => isNonEmptyFile(notices), notices],
  ['SHA256SUMS', () => isNonEmptyFile(hashFile), hashFile],
  ['packaged executable', () => isNonEmptyFile(packagedExecutable), packagedExecutable],
  ['packaged ASAR', () => isNonEmptyFile(packagedAsar), packagedAsar],
  ['packaged baseline', () => isNonEmptyFile(packagedBaseline), packagedBaseline],
  ['packaged README', () => isNonEmptyFile(packagedReadme), packagedReadme],
  ['packaged third-party notices', () => isNonEmptyFile(packagedNotices), packagedNotices],
  ['packaged Electron license', () => isNonEmptyFile(packagedElectronLicense), packagedElectronLicense],
  ['packaged Chromium licenses', () => isNonEmptyFile(packagedChromiumLicenses), packagedChromiumLicenses],
];

const missing = [];
for (const [label, check, path] of requirements) {
  if (!(await check())) missing.push(`${label}: ${path}`);
}

if (missing.length > 0) {
  console.error('PACKAGE VERIFY FAIL\nMissing or empty required artifacts:\n' + missing.map((item) => `- ${item}`).join('\n'));
  process.exitCode = 1;
} else {
  try {
    await verifyPortableZip();
    await verifyHashes();
    verifyPackagedPixi();
    await verifyPackagedLaunch();
    console.log('PACKAGE VERIFY PASS\nArtifacts, streamed SHA-256 values, ZIP equivalence, one-window launch, zero blocked startup HTTP(S)/WebSocket attempts, and zero renderer HTTP(S) resources verified.');
  } catch (error) {
    console.error(`PACKAGE VERIFY FAIL\n${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
