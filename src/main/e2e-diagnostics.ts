import path from 'node:path';

export interface E2eCrashReporterOptions {
  readonly uploadToServer: false;
  readonly ignoreSystemCrashHandler: true;
  readonly productName: 'github-memory-explorer-e2e';
  readonly globalExtra: { readonly execution: 'e2e' };
}

export interface E2eDiagnosticsPaths {
  readonly crashDumpsPath: string;
  readonly logFilePath: string;
}

export interface ConfigureE2eDiagnosticsOptions {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly userDataDirectory: string;
  readonly setCrashDumpsPath: (value: string) => void;
  readonly startCrashReporter: (options: E2eCrashReporterOptions) => void;
}

export interface BuildE2eLaunchEnvironmentOptions {
  readonly inheritedEnvironment: Readonly<NodeJS.ProcessEnv>;
  readonly userDataDirectory: string;
  readonly deterministicServices: boolean;
  readonly startupRefresh?: boolean;
  readonly recoveryScenario?: 'projection-failure-once' | 'invalid-refresh-candidate' | 'empty-first-run';
}

function resolveDiagnosticsPaths(userDataDirectory: string): E2eDiagnosticsPaths {
  const root = path.resolve(userDataDirectory);
  return {
    crashDumpsPath: path.join(root, 'Crashpad'),
    logFilePath: path.join(root, 'electron.log'),
  };
}

export function configureE2eDiagnostics(
  options: ConfigureE2eDiagnosticsOptions,
): E2eDiagnosticsPaths | undefined {
  if (options.environment.GITHUB_MEMORY_EXPLORER_E2E !== '1') return undefined;
  const paths = resolveDiagnosticsPaths(options.userDataDirectory);
  options.setCrashDumpsPath(paths.crashDumpsPath);
  options.startCrashReporter({
    uploadToServer: false,
    ignoreSystemCrashHandler: true,
    productName: 'github-memory-explorer-e2e',
    globalExtra: { execution: 'e2e' },
  });
  return paths;
}

export function buildE2eLaunchEnvironment(
  options: BuildE2eLaunchEnvironmentOptions,
): NodeJS.ProcessEnv {
  const paths = resolveDiagnosticsPaths(options.userDataDirectory);
  const environment: NodeJS.ProcessEnv = { ...options.inheritedEnvironment };
  delete environment.ELECTRON_DEFAULT_ERROR_MODE;
  delete environment.ELECTRON_ENABLE_STACK_DUMPING;
  delete environment.GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO;
  return {
    ...environment,
    GITHUB_MEMORY_EXPLORER_E2E: '1',
    GITHUB_MEMORY_EXPLORER_E2E_USER_DATA: path.resolve(options.userDataDirectory),
    GITHUB_MEMORY_EXPLORER_E2E_SERVICES: options.deterministicServices ? '1' : '0',
    GITHUB_MEMORY_EXPLORER_E2E_STARTUP_REFRESH: options.startupRefresh === false ? '0' : '1',
    ...(options.recoveryScenario === undefined
      ? {}
      : { GITHUB_MEMORY_EXPLORER_E2E_RECOVERY_SCENARIO: options.recoveryScenario }),
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_LOG_FILE: paths.logFilePath,
  };
}
