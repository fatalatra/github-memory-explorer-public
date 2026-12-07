import { isAbsolute, join, relative, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  buildE2eLaunchEnvironment,
  configureE2eDiagnostics,
} from '../../src/main/e2e-diagnostics';

function expectStrictlyInside(parent: string, child: string): void {
  const fromParent = relative(parent, child);
  expect(isAbsolute(child)).toBe(true);
  expect(fromParent).not.toBe('');
  expect(fromParent.startsWith('..')).toBe(false);
  expect(isAbsolute(fromParent)).toBe(false);
}

describe('E2E crash diagnostics', () => {
  it('is a no-op outside E2E', () => {
    const setCrashDumpsPath = vi.fn();
    const startCrashReporter = vi.fn();

    const result = configureE2eDiagnostics({
      environment: { GITHUB_MEMORY_EXPLORER_E2E: '0' },
      userDataDirectory: resolve('not-an-e2e-profile'),
      setCrashDumpsPath,
      startCrashReporter,
    });

    expect(result).toBeUndefined();
    expect(setCrashDumpsPath).not.toHaveBeenCalled();
    expect(startCrashReporter).not.toHaveBeenCalled();
  });

  it('sets in-profile paths before starting Crashpad with exact private options', () => {
    const userDataDirectory = resolve('temporary', 'github-memory-explorer-e2e-diagnostics');
    const calls: string[] = [];
    const setCrashDumpsPath = vi.fn((value: string) => {
      calls.push(`path:${value}`);
    });
    const startCrashReporter = vi.fn(() => {
      calls.push('start');
    });

    const result = configureE2eDiagnostics({
      environment: { GITHUB_MEMORY_EXPLORER_E2E: '1' },
      userDataDirectory,
      setCrashDumpsPath,
      startCrashReporter,
    });

    expect(result).toEqual({
      crashDumpsPath: join(userDataDirectory, 'Crashpad'),
      logFilePath: join(userDataDirectory, 'electron.log'),
    });
    expectStrictlyInside(userDataDirectory, result!.crashDumpsPath);
    expectStrictlyInside(userDataDirectory, result!.logFilePath);
    expect(calls).toEqual([`path:${result!.crashDumpsPath}`, 'start']);
    expect(startCrashReporter).toHaveBeenCalledWith({
      uploadToServer: false,
      ignoreSystemCrashHandler: true,
      productName: 'github-memory-explorer-e2e',
      globalExtra: { execution: 'e2e' },
    });
  });

  it('builds a pure launch environment with exact logging and no inherited crash handlers', () => {
    const userDataDirectory = resolve('temporary', 'github-memory-explorer-e2e-environment');
    const inherited = {
      Path: 'C:\\Windows\\System32',
      UNRELATED_VALUE: 'preserved',
      ELECTRON_DEFAULT_ERROR_MODE: '1',
      ELECTRON_ENABLE_STACK_DUMPING: '1',
      ELECTRON_ENABLE_LOGGING: '0',
      ELECTRON_LOG_FILE: 'C:\\outside\\electron.log',
    };

    const result = buildE2eLaunchEnvironment({
      inheritedEnvironment: inherited,
      userDataDirectory,
      deterministicServices: false,
    });

    expect(result).toMatchObject({
      Path: 'C:\\Windows\\System32',
      UNRELATED_VALUE: 'preserved',
      GITHUB_MEMORY_EXPLORER_E2E: '1',
      GITHUB_MEMORY_EXPLORER_E2E_USER_DATA: userDataDirectory,
      GITHUB_MEMORY_EXPLORER_E2E_SERVICES: '0',
      GITHUB_MEMORY_EXPLORER_E2E_STARTUP_REFRESH: '1',
      ELECTRON_ENABLE_LOGGING: '1',
      ELECTRON_LOG_FILE: join(userDataDirectory, 'electron.log'),
    });
    expect(result.ELECTRON_DEFAULT_ERROR_MODE).toBeUndefined();
    expect(result.ELECTRON_ENABLE_STACK_DUMPING).toBeUndefined();
    expectStrictlyInside(userDataDirectory, result.ELECTRON_LOG_FILE!);
    expect(inherited).toEqual({
      Path: 'C:\\Windows\\System32',
      UNRELATED_VALUE: 'preserved',
      ELECTRON_DEFAULT_ERROR_MODE: '1',
      ELECTRON_ENABLE_STACK_DUMPING: '1',
      ELECTRON_ENABLE_LOGGING: '0',
      ELECTRON_LOG_FILE: 'C:\\outside\\electron.log',
    });
  });

  it('allows an E2E-only launch to disable startup refresh while default remains enabled', () => {
    const userDataDirectory = resolve('temporary', 'github-memory-explorer-e2e-no-startup');
    const result = buildE2eLaunchEnvironment({
      inheritedEnvironment: {},
      userDataDirectory,
      deterministicServices: true,
      startupRefresh: false,
    });

    expect(result.GITHUB_MEMORY_EXPLORER_E2E_STARTUP_REFRESH).toBe('0');
  });

  it('passes an explicit recovery scenario without inheriting unrelated scenario state', () => {
    const userDataDirectory = resolve('temporary', 'github-memory-explorer-e2e-recovery');
    const result = buildE2eLaunchEnvironment({
      inheritedEnvironment: { GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO: 'invalid-refresh-candidate' },
      userDataDirectory,
      deterministicServices: true,
      recoveryScenario: 'projection-failure-once',
    });

    expect(result.GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO).toBe('projection-failure-once');
  });
});
