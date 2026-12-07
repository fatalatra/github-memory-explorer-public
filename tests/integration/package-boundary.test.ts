import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = process.cwd();

/**
 * The packaged-performance/visual/effects-stress harness scripts live OUTSIDE the repo
 * at <repo>/../../.superpowers/sdd (they were never vendored — see initial commit 09c22f1).
 * On machines without that sibling directory the two harness-contract tests below are
 * skipped; to enable them, place verify-packaged-performance-matrix.cjs,
 * capture-packaged-visual-matrix.cjs and verify-packaged-effects-stress.cjs there.
 */
const sddRoot = resolve(appRoot, '..', '..', '.superpowers', 'sdd');
const sddHarnessAvailable = [
  'verify-packaged-performance-matrix.cjs',
  'capture-packaged-visual-matrix.cjs',
  'verify-packaged-effects-stress.cjs',
].every((name) => existsSync(resolve(sddRoot, name)));

describe('portable package boundary', () => {
  it.skipIf(!sddHarnessAvailable)('enforces split packaged performance, visual, and effects stress harness contracts', () => {
    const performance = readFileSync(resolve(sddRoot, 'verify-packaged-performance-matrix.cjs'), 'utf8');
    const visual = readFileSync(resolve(sddRoot, 'capture-packaged-visual-matrix.cjs'), 'utf8');
    const stressPath = resolve(sddRoot, 'verify-packaged-effects-stress.cjs');
    expect(existsSync(stressPath)).toBe(true);
    const stress = existsSync(stressPath) ? readFileSync(stressPath, 'utf8') : '';

    for (const required of [
      'GME_QUALITY',
      "quality === 'auto' || quality === 'ultra'",
      'packaged-performance-matrix-${quality}-result.json',
      'schemaVersion: 2',
      'qualityPreference: quality',
      'observedTiers',
      'frameSamples',
      'maxLongTaskMs',
      'poolMaxima',
      'effectsQuality: quality',
      "data-effects-preference",
      "data-effects-tier",
    ]) expect(performance).toContain(required);
    expect(performance).toContain('medianFrameMs');
    expect(performance).toContain('p95FrameMs');
    expect(performance).toContain('selectionMs');
    expect(performance).toMatch(/medianFrameMs[\s\S]*16\.7/u);
    expect(performance).toMatch(/p95FrameMs[\s\S]*33\.3/u);
    expect(performance).toMatch(/maxLongTaskMs[\s\S]*100/u);
    expect(performance).toContain('const manifestResults = results.map');
    expect(performance).toContain('coldSamples: results.map');
    expect(performance).not.toContain('coldSamples: evidence.results.map');
    expect(performance).not.toContain('GME_MATRIX_LIMIT');
    expect(performance).toContain('const expectedResultCount = scales.length * sizes.length');
    expect(performance).toContain('results.length === expectedResultCount');
    expect(performance).toContain('uniqueCombinations.size === expectedResultCount');
    expect(performance).toMatch(/assert\(results\.length === expectedResultCount[\s\S]*passed: true/u);

    for (const required of [
      'GME_SCALE',
      "['1', '1.25', '1.5']",
      'manifest-${scaleDefinition.directory}.json',
      'contact-sheet-${scale.directory}.jpg',
      'GITHUB_MEMORY_EXPLORER_E2E_EFFECTS_CLOCK',
      'manual',
    ]) expect(visual).toContain(required);
    expect(visual).not.toContain('fs.rmSync(outputRoot, { recursive: true');
    expect(visual).toMatch(/stateName\.startsWith\('mode-crossfade-'\)[\s\S]*data-mode="blueprint"/u);
    expect(visual).toContain('async function waitForSelectedMode');
    expect(visual).toContain('async function advanceManualTransition');
    expect(visual).toMatch(/stateName\.startsWith\('mode-crossfade-'\)[\s\S]*waitForSelectedMode\(page, 'blueprint'\)/u);
    expect(visual).toContain('const modeCrossfadeMatch = /^mode-crossfade-(\\d+)ms$/u.exec(expectedState)');
    expect(visual).toContain("state.modeTransition === (elapsed < 260 ? 'running' : 'complete')");

    for (const required of [
      '60_000',
      'packaged-effects-stress-result.json',
      'schemaVersion: 1',
      'durationMs',
      'iterationCount',
      'medianFrameMs',
      'p95FrameMs',
      'maxLongTaskMs',
      'maxCoordinateDriftCssPx',
      'maxEffectsCanvases',
      'maxActiveRafs',
      'blankFrameCount',
      'pageErrors',
      'consoleErrors',
      'poolMaxima',
      'fallbackFunctional',
      'process.exitCode = 1',
      'EXPECTED_CONTEXT_LOSS_TERMINAL_MESSAGE',
      'EXPECTED_CONTEXT_LOSS_TERMINAL_URL',
      'Graph effects disabled failed',
      '/dist/assets/index-',
      'message.location()',
      'expectedTerminalErrors.length === 1',
      'unexpectedConsoleErrors.length === 0',
      "data-effects-status') === 'disabled'",
      "toHaveCSS('opacity', '1')",
      'name: /^(?:Play Chronicle timeline|Pause Chronicle playback)$/u',
      "name: 'Chronicle playhead', exact: true",
      'if (await toggle.isDisabled())',
      "await playhead.fill(await playhead.getAttribute('min') ?? '0')",
    ]) expect(stress).toContain(required);
  });

  it.skipIf(!sddHarnessAvailable)('behaviorally rejects partial or duplicate matrices and narrowly classifies the expected terminal log', () => {
    const performancePath = resolve(sddRoot, 'verify-packaged-performance-matrix.cjs');
    const stressPath = resolve(sddRoot, 'verify-packaged-effects-stress.cjs');
    const probe = spawnSync(process.execPath, ['-e', `
      const performanceHarness = require(process.argv[1]);
      const stress = require(process.argv[2]);
      const full = [1, 1.25, 1.5].flatMap((scale) => [
        { scale, requested: { width: 1024, height: 680 } },
        { scale, requested: { width: 1440, height: 900 } },
      ]);
      const rejected = (value) => { try { performanceHarness.validateCompleteMatrix(value); return false; } catch { return true; } };
      const entry = (text, url) => ({ text, url, lineNumber: 1, columnNumber: 1 });
      const expectedUrl = 'file:///C:/portable/resources/app.asar/dist/assets/index-a1b2c3.js';
      process.stdout.write(JSON.stringify({
        fullAccepted: !rejected(full),
        partialRejected: rejected(full.slice(0, 5)),
        duplicateRejected: rejected(Array.from({ length: 6 }, () => full[0])),
        expectedClassified: stress.isExpectedContextLossTerminalError(entry(
          stress.EXPECTED_CONTEXT_LOSS_TERMINAL_MESSAGE, expectedUrl,
        )),
        wrongMessageRejected: !stress.isExpectedContextLossTerminalError(entry('Graph effects failed', expectedUrl)),
        wrongPathRejected: !stress.isExpectedContextLossTerminalError(entry(
          stress.EXPECTED_CONTEXT_LOSS_TERMINAL_MESSAGE, 'file:///C:/portable/other.js',
        )),
      }));
    `, performancePath, stressPath], {
      cwd: appRoot,
      encoding: 'utf8',
      env: { ...process.env, GME_QUALITY: 'auto' },
    });

    expect(probe.status, probe.stderr).toBe(0);
    expect(JSON.parse(probe.stdout)).toEqual({
      fullAccepted: true,
      partialRejected: true,
      duplicateRejected: true,
      expectedClassified: true,
      wrongMessageRejected: true,
      wrongPathRejected: true,
    });
  });

  it('pins PixiJS exactly and records matching lock metadata and its MIT notice', () => {
    const manifest = JSON.parse(readFileSync(resolve(appRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const lock = JSON.parse(readFileSync(resolve(appRoot, 'package-lock.json'), 'utf8')) as {
      packages?: Record<string, { version?: string; license?: string; dependencies?: Record<string, string> }>;
    };
    const notices = readFileSync(resolve(appRoot, 'THIRD_PARTY_NOTICES.txt'), 'utf8');

    expect(manifest.dependencies?.['pixi.js']).toBe('8.19.0');
    expect(lock.packages?.['']?.dependencies?.['pixi.js']).toBe('8.19.0');
    expect(lock.packages?.['node_modules/pixi.js']?.version).toBe('8.19.0');
    expect(lock.packages?.['node_modules/pixi.js']?.license).toBe('MIT');
    expect(notices).toContain('PixiJS 8.19.0');
    expect(notices).toContain('Package: pixi.js');
    expect(notices).toContain('License identifier from installed metadata: MIT');
    expect(notices).toContain('Installed metadata: node_modules/pixi.js/package.json');
    const pixiPackage = JSON.parse(readFileSync(resolve(appRoot, 'node_modules/pixi.js/package.json'), 'utf8')) as {
      exports?: Record<string, unknown>;
    };
    expect(pixiPackage.exports).toHaveProperty('./unsafe-eval');
    expect(existsSync(resolve(appRoot, 'node_modules/pixi.js/lib/unsafe-eval/init.mjs'))).toBe(true);
  });

  it('runs the icon package script and writes a non-empty ICO', () => {
    const icon = resolve(appRoot, 'resources/icon.ico');
    rmSync(icon, { force: true });
    const result = spawnSync(process.execPath, [
      resolve(appRoot, 'node_modules/tsx/dist/cli.mjs'),
      resolve(appRoot, 'scripts/build-icon.ts'),
    ], { cwd: appRoot, encoding: 'utf8' });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(existsSync(icon)).toBe(true);
    expect(statSync(icon).size).toBeGreaterThan(0);
  });

  it('places README and notices beside the unpacked executable', () => {
    const builder = readFileSync(resolve(appRoot, 'electron-builder.yml'), 'utf8');
    expect(builder).toMatch(/extraFiles:[\s\S]*from: README-RU\.md[\s\S]*to: README-RU\.md/u);
    expect(builder).toMatch(/extraFiles:[\s\S]*from: THIRD_PARTY_NOTICES\.txt[\s\S]*to: THIRD_PARTY_NOTICES\.txt/u);
    expect(builder).toMatch(/extraResources:[\s\S]*from: resources\/baseline-v2\.json[\s\S]*to: baseline-v2\.json/u);
  });

  it('requires the packaged baseline/docs and delegates ZIP equivalence to one fixed PowerShell script', () => {
    const verifier = readFileSync(resolve(appRoot, 'scripts/verify-package.mjs'), 'utf8');
    expect(verifier).toContain("github-memory-explorer-e2e-");
    expect(verifier).toContain("join(portableDirectory, 'resources', 'baseline-v2.json')");
    expect(verifier).toContain("join(portableDirectory, 'README-RU.md')");
    expect(verifier).toContain("join(portableDirectory, 'THIRD_PARTY_NOTICES.txt')");
    expect(verifier).toContain("verify-portable-zip.ps1");
    expect(verifier).toContain('createReadStream');
    expect(verifier).toContain('for await (const chunk of input)');
    expect(verifier).toContain("join(portableDirectory, 'LICENSE.electron.txt')");
    expect(verifier).toContain("join(portableDirectory, 'LICENSES.chromium.html')");
    expect(verifier).toContain('data-effects-status');
    expect(verifier).toMatch(/ready[\s\S]*fallback[\s\S]*disabled/u);
    expect(verifier).toContain('initializing');
    expect(verifier).toContain("node_modules/pixi.js");
    expect(verifier).toContain("entry.replaceAll('\\\\', '/')");

    const inspectionScript = resolve(appRoot, 'scripts/verify-portable-zip.ps1');
    expect(existsSync(inspectionScript)).toBe(true);
    if (!existsSync(inspectionScript)) return;
    const powershell = readFileSync(inspectionScript, 'utf8');
    for (const required of [
      'GitHub Memory Explorer.exe',
      'resources/app.asar',
      'resources/baseline-v2.json',
      'README-RU.md',
      'THIRD_PARTY_NOTICES.txt',
      'LICENSE.electron.txt',
      'LICENSES.chromium.html',
    ]) expect(powershell).toContain(required);
    expect(powershell).toContain('System.IO.Compression.ZipArchive');
    expect(powershell).toContain('ComputeHash');
  });

  it('verifies the early sanitized network journal before claiming zero startup network', () => {
    const verifier = readFileSync(resolve(appRoot, 'scripts/verify-package.mjs'), 'utf8');
    expect(verifier).toContain('e2e-network-attempt-count.json');
    expect(verifier).toContain('blockedRemoteRequestAttempts');
    expect(verifier).toContain('zero blocked startup HTTP(S)/WebSocket attempts');
  });
});
