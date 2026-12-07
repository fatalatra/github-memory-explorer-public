import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planBaselineBuild, resolveBaselinePaths } from '../../scripts/resolve-baseline-input';

const repoRoot = process.cwd();

describe('build-baseline input resolution', () => {
  it('regenerates when the dataset exists', () => {
    const paths = resolveBaselinePaths({}, repoRoot);
    const plan = planBaselineBuild(paths, () => true);

    expect(plan.action).toBe('regenerate');
    expect(plan.paths).toBe(paths);
  });

  it('skips regeneration when the dataset is missing but the committed baseline exists', () => {
    const paths = resolveBaselinePaths({}, repoRoot);
    const plan = planBaselineBuild(paths, (path) => path === paths.baselinePath);

    expect(plan.action).toBe('skip');
    expect(plan.action === 'skip' && plan.message).toContain('skipping regeneration');
  });

  it('fails with a clear error when neither dataset nor baseline exists', () => {
    const paths = resolveBaselinePaths({}, repoRoot);
    const plan = planBaselineBuild(paths, () => false);

    expect(plan.action).toBe('error');
    expect(plan.action === 'error' && plan.message).toContain('GME_V1_DATASET');
    expect(plan.action === 'error' && plan.message).toContain('resources/baseline-v2.json');
  });

  it('honours the GME_V1_DATASET override like the dataset-gated tests', () => {
    const paths = resolveBaselinePaths({ GME_V1_DATASET: '/nonexistent/custom-dataset.json' }, repoRoot);

    expect(paths.datasetFromEnv).toBe(true);
    expect(paths.datasetPath).toBe(resolve('/nonexistent/custom-dataset.json'));
  });

  it('defaults the dataset path to the sibling work checkout and the baseline into resources', () => {
    const paths = resolveBaselinePaths({}, repoRoot);

    expect(paths.datasetFromEnv).toBe(false);
    expect(paths.datasetPath).toBe(
      resolve(repoRoot, '..', '..', 'work', 'github-memory', 'github-memory-dataset.json'),
    );
    expect(paths.baselinePath).toBe(resolve(repoRoot, 'resources', 'baseline-v2.json'));
  });
});
