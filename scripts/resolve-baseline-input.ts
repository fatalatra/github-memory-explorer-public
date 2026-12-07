import { resolve } from 'node:path';

/**
 * Pure path/plan resolution for scripts/build-baseline.ts, extracted so the
 * skip/error behaviour is unit-testable without touching the real dataset or
 * the committed resources/baseline-v2.json.
 */

export interface BaselinePaths {
  readonly datasetPath: string;
  readonly baselinePath: string;
  readonly datasetFromEnv: boolean;
}

export type BaselinePlan =
  | { readonly action: 'regenerate'; readonly paths: BaselinePaths }
  | { readonly action: 'skip'; readonly paths: BaselinePaths; readonly message: string }
  | { readonly action: 'error'; readonly paths: BaselinePaths; readonly message: string };

export function resolveBaselinePaths(
  env: { readonly GME_V1_DATASET?: string | undefined },
  repoRoot: string,
): BaselinePaths {
  const fromEnv = env.GME_V1_DATASET;
  const datasetFromEnv = typeof fromEnv === 'string' && fromEnv.length > 0;
  return {
    datasetPath: datasetFromEnv
      ? resolve(fromEnv)
      : resolve(repoRoot, '..', '..', 'work', 'github-memory', 'github-memory-dataset.json'),
    baselinePath: resolve(repoRoot, 'resources', 'baseline-v2.json'),
    datasetFromEnv,
  };
}

export function planBaselineBuild(
  paths: BaselinePaths,
  exists: (path: string) => boolean,
): BaselinePlan {
  if (exists(paths.datasetPath)) {
    return { action: 'regenerate', paths };
  }
  if (exists(paths.baselinePath)) {
    return {
      action: 'skip',
      paths,
      message: `baseline-v2.json exists, dataset not found (${paths.datasetPath}) — skipping regeneration`,
    };
  }
  return {
    action: 'error',
    paths,
    message: [
      `Baseline input missing: dataset not found at ${paths.datasetPath}`,
      'and no committed resources/baseline-v2.json to fall back on.',
      'Restore resources/baseline-v2.json from git or provide the V1 dataset at',
      '<repo>/../../work/github-memory/github-memory-dataset.json',
      'or via the GME_V1_DATASET environment variable.',
    ].join(' '),
  };
}
