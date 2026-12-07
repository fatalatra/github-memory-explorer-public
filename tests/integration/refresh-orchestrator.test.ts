import { promises as fs } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { SnapshotRepositoryStep } from '../../src/main/services/snapshot-repository';
import { assertSafeSnapshot } from '../../src/shared/safety';
import type { SnapshotV2 } from '../../src/shared/contracts';
import {
  createRefreshHarness,
  type RefreshHarness,
} from '../fixtures/refresh-harness';

const harnesses: RefreshHarness[] = [];

async function harness(options?: Parameters<typeof createRefreshHarness>[0]): Promise<RefreshHarness> {
  const value = await createRefreshHarness(options);
  harnesses.push(value);
  return value;
}

async function tempNames(value: RefreshHarness): Promise<string[]> {
  return (await fs.readdir(value.paths.snapshotsDirectory))
    .filter((name) => name.endsWith('.tmp'))
    .sort();
}

function entitiesFor(snapshot: SnapshotV2, repositoryName: string, type: string): string[] {
  const repository = snapshot.entities.find((entity) => (
    entity.type === 'repository' && entity.label === repositoryName
  ));
  if (!repository) return [];
  return snapshot.entities
    .filter((entity) => entity.repositoryId === repository.id && entity.type === type)
    .map((entity) => entity.id)
    .sort();
}

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((value) => value.cleanup()));
});

describe('RefreshOrchestrator', () => {
  it('leaves current bytes unchanged and no temp when cancelled immediately', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);

    const run = value.orchestrator.run();
    value.orchestrator.cancel();

    await expect(run).resolves.toMatchObject({ status: 'cancelled' });
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(await tempNames(value)).toEqual([]);
  });

  it.each([
    'auth',
    'repositories',
    'metadata',
    'trees',
    'activity',
    'sanitize',
    'layouts',
    'promote',
  ] as const)('cancellation during %s discards the candidate without a temp file', async (stage) => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    let cancelled = false;
    const progressStages: string[] = [];
    let cancellationIndex = -1;
    value.orchestrator.subscribe((progress) => {
      progressStages.push(progress.stage);
      if (!cancelled && progress.stage === stage) {
        cancelled = true;
        cancellationIndex = progressStages.length - 1;
        value.orchestrator.cancel();
      }
    });

    const result = await value.orchestrator.run();

    expect(cancelled).toBe(true);
    expect(result.status).toBe('cancelled');
    expect(progressStages.slice(cancellationIndex + 1)).toEqual([]);
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(await tempNames(value)).toEqual([]);
  });

  it('promotes safe successes and marks a failed repository class stale', async () => {
    const value = await harness();
    const before = await value.repository.loadCurrent();
    const oldSignalCommits = entitiesFor(before, 'signal-platform', 'commit');
    const oldCoachCommits = entitiesFor(before, 'coachapp', 'commit');
    value.gateway.failClass('signal-platform', 'commits');

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(result.snapshot.coverage['signal-platform:commits'].retrieval).toBe('stale');
    expect(result.snapshot.coverage['coachapp:commits'].retrieval).toBe('complete');
    expect(entitiesFor(result.snapshot, 'signal-platform', 'commit')).toEqual(oldSignalCommits);
    expect(entitiesFor(result.snapshot, 'coachapp', 'commit')).not.toEqual(oldCoachCommits);
    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(result.snapshot));
  });

  it('replaces successful classes while retaining only the failed class in the same repository', async () => {
    const value = await harness();
    const before = await value.repository.loadCurrent();
    const oldCommits = entitiesFor(before, 'signal-platform', 'commit');
    const oldArtifacts = entitiesFor(before, 'signal-platform', 'artifact');
    value.gateway.failClass('signal-platform', 'commits');

    const result = await value.orchestrator.run();

    expect(entitiesFor(result.snapshot, 'signal-platform', 'commit')).toEqual(oldCommits);
    expect(entitiesFor(result.snapshot, 'signal-platform', 'artifact')).toEqual([]);
    expect(entitiesFor(result.snapshot, 'signal-platform', 'file')).not.toEqual([]);
    expect(entitiesFor(result.snapshot, 'signal-platform', 'file')).not.toEqual(oldArtifacts);
    expect(result.snapshot.coverage['signal-platform:artifacts'].retrieval).toBe('complete');
  });

  it('classifies pagination caps and tree truncation as partial and still promotes once', async () => {
    const value = await harness();
    value.gateway.partialClass('coachapp', 'commits', 3);
    value.gateway.partialClass('signal-platform', 'tree', 1);

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(result.snapshot.coverage['coachapp:commits']).toMatchObject({
      retrieval: 'partial',
      omitted: 3,
    });
    expect(result.snapshot.coverage['signal-platform:artifacts']).toMatchObject({
      retrieval: 'partial',
      omitted: 1,
    });
    expect(value.transactionSteps.filter((step) => step === 'after-rename-next-to-current')).toHaveLength(1);
  });

  it('marks every retained class stale when a known repository is absent from a partial enumeration', async () => {
    const value = await harness();
    value.gateway.usePartialRepositoryList('signal-platform');

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(result.snapshot.entities.some((entity) => (
      entity.type === 'repository' && entity.label === 'signal-platform'
    ))).toBe(true);
    for (const className of [
      'repositories', 'artifacts', 'commits', 'issues', 'pullRequests', 'activityBuckets',
    ]) {
      expect(result.snapshot.coverage[`signal-platform:${className}`].retrieval).toBe('stale');
    }
    expect(value.gateway.calls.slices).not.toContain('signal-platform');
    expect(await fs.readFile(value.paths.current)).toEqual(assertSafeSnapshot(result.snapshot));
  });

  it('finishes an overall timeout as partial, retaining unfinished classes stale', async () => {
    const value = await harness({ overallTimeoutMs: 20 });
    const before = await fs.readFile(value.paths.current);
    value.gateway.holdRepository('signal-platform');

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(result.snapshot.coverage['signal-platform:commits'].retrieval).toBe('stale');
    expect(result.snapshot.coverage['coachapp:commits'].retrieval).toBe('complete');
    expect(await fs.readFile(value.paths.current)).not.toEqual(before);
    expect(await tempNames(value)).toEqual([]);
  });

  it('coalesces concurrent run calls into exactly one refresh', async () => {
    const value = await harness();
    value.gateway.holdRepository('coachapp');

    const first = value.orchestrator.run();
    const second = value.orchestrator.run();
    expect(second).toBe(first);
    value.gateway.releaseRepository('coachapp');

    await expect(first).resolves.toMatchObject({ status: 'complete' });
    expect(value.gateway.calls.auth).toBe(1);
    expect(value.gateway.calls.repositories).toBe(1);
    expect(value.transactionSteps.filter((step) => step === 'after-rename-next-to-current')).toHaveLength(1);
  });

  it('isolates throwing progress subscribers and stops delivery after unsubscribe', async () => {
    const value = await harness();
    const received: string[] = [];
    value.orchestrator.subscribe(() => {
      throw new Error('listener raw-secret-sentinel');
    });
    let unsubscribe = (): void => undefined;
    unsubscribe = value.orchestrator.subscribe((progress) => {
      received.push(progress.stage);
      unsubscribe();
    });

    const result = await value.orchestrator.run();

    expect(result.status).toBe('complete');
    expect(received).toHaveLength(1);
  });

  it('emits bounded progress through promote without exposing repository names as ids', async () => {
    const value = await harness();
    const progress: Array<{ stage: string; completed: number; total: number; repositoryId?: string }> = [];
    value.orchestrator.subscribe((item) => progress.push(item));

    await value.orchestrator.run();

    expect(progress.map((item) => item.stage)).toEqual(expect.arrayContaining([
      'auth', 'repositories', 'metadata', 'trees', 'activity', 'sanitize', 'layouts', 'promote',
    ]));
    expect(progress.every((item) => (
      Number.isSafeInteger(item.completed)
      && Number.isSafeInteger(item.total)
      && item.completed >= 0
      && item.completed <= item.total
    ))).toBe(true);
    expect(progress.filter((item) => item.repositoryId).every((item) => (
      /^repository:[a-f0-9]{20}$/u.test(item.repositoryId!)
    ))).toBe(true);
  });

  it('filters an unsafe slice before serialization without leaking its raw payload', async () => {
    const value = await harness();
    const marker = 'password=raw-refresh-sentinel';
    value.gateway.useUnsafeCommit('coachapp', marker);

    const result = await value.orchestrator.run();

    expect(result.status).toBe('complete');
    expect(result.snapshot.coverage['coachapp:commits']).toMatchObject({
      retrieval: 'complete',
      safety: 'filtered',
      loaded: 0,
      omitted: 1,
    });
    expect((await fs.readFile(value.paths.current, 'utf8'))).not.toContain(marker);
    expect(JSON.stringify(value.diagnostics)).not.toContain(marker);
  });

  it('adds exact upstream and local repository metadata safety omissions', async () => {
    const value = await harness();
    const marker = 'password=raw-repository-metadata-sentinel';
    value.gateway.useRepositorySafetyOmissions('coachapp', 3, marker);

    const result = await value.orchestrator.run();

    expect(result.status).toBe('complete');
    expect(result.snapshot.coverage['coachapp:repositories']).toMatchObject({
      retrieval: 'complete',
      safety: 'filtered',
      loaded: 1,
      omitted: 4,
    });
    expect(result.snapshot.coverage['ai-sync:repositories']).toMatchObject({
      safety: 'clean',
      omitted: 0,
    });
    expect(await fs.readFile(value.paths.current, 'utf8')).not.toContain(marker);
    expect(JSON.stringify(value.diagnostics)).not.toContain(marker);
  });

  it('marks a derived URL omission filtered while retaining a valid numeric SHA', async () => {
    const value = await harness();
    const numericSha = '1234567890123456789012345678901234567890';
    value.gateway.useCommitSha('coachapp', numericSha);

    const result = await value.orchestrator.run();

    const commit = result.snapshot.entities.find((entity) => (
      entity.type === 'commit' && entity.sha === numericSha
    ));
    expect(result.status).toBe('complete');
    expect(commit).toBeDefined();
    expect(commit?.url).toBeUndefined();
    expect(result.snapshot.coverage['coachapp:commits']).toMatchObject({
      retrieval: 'complete',
      safety: 'filtered',
      loaded: 1,
      omitted: 1,
    });
  });

  it('retains a valid numeric issue id when its derived URL is safety-filtered', async () => {
    const value = await harness();
    const numericIssue = 20_255_550_123;
    value.gateway.useIssueNumber('coachapp', numericIssue);

    const result = await value.orchestrator.run();

    const issue = result.snapshot.entities.find((entity) => (
      entity.type === 'issue' && entity.number === numericIssue
    ));
    expect(result.status).toBe('complete');
    expect(issue).toBeDefined();
    expect(issue?.url).toBeUndefined();
    expect(result.snapshot.coverage['coachapp:issues']).toMatchObject({
      retrieval: 'complete',
      safety: 'filtered',
      loaded: 1,
      omitted: 1,
    });
  });

  it('rejects duplicate repository input as an invalid candidate and leaves current untouched', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    value.gateway.useDuplicateRepositoryList();

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(value.transactionSteps).not.toContain('after-write-next');
    expect(await tempNames(value)).toEqual([]);
  });

  it('sanitizes thrown gateway payloads from diagnostics', async () => {
    const observed: unknown[] = [];
    const value = await harness({ onDiagnostic: (diagnostic) => observed.push(diagnostic) });
    const marker = 'ghp_raw-secret-sentinel-that-must-never-appear';
    value.gateway.throwRepository('coachapp', marker);

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(result.snapshot.coverage['coachapp:commits'].retrieval).toBe('stale');
    expect(JSON.stringify(observed)).not.toContain(marker);
    expect(observed.length).toBeGreaterThan(0);
  });

  it.each([
    'after-rename-current-to-previous',
    'after-rename-next-to-current',
  ] satisfies SnapshotRepositoryStep[])('cancellation at promotion boundary %s restores current bytes', async (step) => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    value.cancelPromotionAt(step);

    const result = await value.orchestrator.run();

    expect(result.status).toBe('cancelled');
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(await tempNames(value)).toEqual([]);
  });

  it('treats a cancel-vs-resolution race as cancellation with no disk mutation', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    value.gateway.holdRepository('coachapp');

    const run = value.orchestrator.run();
    value.gateway.releaseRepository('coachapp');
    value.orchestrator.cancel();

    await expect(run).resolves.toMatchObject({ status: 'cancelled' });
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(await tempNames(value)).toEqual([]);
  });

  it('keeps the last stable snapshot when authentication fails', async () => {
    const value = await harness();
    const before = await fs.readFile(value.paths.current);
    value.gateway.failAuthentication('authorization: raw-secret-sentinel');

    const result = await value.orchestrator.run();

    expect(result.status).toBe('partial');
    expect(await fs.readFile(value.paths.current)).toEqual(before);
    expect(JSON.stringify(value.diagnostics)).not.toContain('raw-secret-sentinel');
  });
});
