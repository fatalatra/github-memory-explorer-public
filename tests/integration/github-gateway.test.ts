import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GithubGateway,
  type GithubRepository,
} from '../../src/main/services/github-gateway';
import {
  GhRunner,
  GhRunnerError,
  type GhDiagnostic,
  type GhGetRequest,
} from '../../src/main/services/gh-runner';
import {
  FakeGhRunner,
  FakeGhChildProcess,
  createSpawnHarness,
  rawCommit,
  rawIssue,
  rawPullRequest,
  rawRepository,
  rawTree,
  type FakeProcessScenario,
} from '../fixtures/gh-pages';

const signal = (): AbortSignal => new AbortController().signal;

function repositoryInput(overrides: Partial<GithubRepository> = {}): GithubRepository {
  return {
    id: 101,
    name: 'memory-explorer',
    owner: 'fatalatra',
    visibility: 'private',
    defaultBranch: 'main',
    language: 'TypeScript',
    topics: ['memory', 'visualization'],
    description: 'A safe repository description',
    safetyOmitted: 0,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2026-07-10T12:00:00Z',
    pushedAt: '2026-07-10T12:00:00Z',
    url: 'https://github.com/fatalatra/memory-explorer',
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function emitLateErrors(child: FakeGhChildProcess): string[] {
  const thrown: string[] = [];
  const emissions: readonly [string, () => void][] = [
    ['child', () => { child.emit('error', new Error('late-child')); }],
    ['stdout', () => { child.stdout.emit('error', new Error('late-stdout')); }],
    ['stderr', () => { child.stderr.emit('error', new Error('late-stderr')); }],
  ];
  for (const [source, emit] of emissions) {
    try {
      emit();
    } catch (error) {
      thrown.push(`${source}:${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return thrown;
}

function finishChild(child: FakeGhChildProcess): void {
  child.stdout.emit('close');
  child.stderr.emit('close');
  child.emit('close', null, 'SIGTERM');
}

function expectTerminalCleanup(child: FakeGhChildProcess): void {
  expect(child.listenerCount('close')).toBe(0);
  expect(child.listenerCount('error')).toBe(0);
  expect(child.stdout.listenerCount('data')).toBe(0);
  expect(child.stdout.listenerCount('error')).toBe(0);
  expect(child.stderr.listenerCount('data')).toBe(0);
  expect(child.stderr.listenerCount('error')).toBe(0);
}

describe('GhRunner GET boundary', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses only allowlisted GET argv with no shell', async () => {
    const runner = new FakeGhRunner();
    const gateway = new GithubGateway(runner);
    await gateway.listOwnedRepositories(signal());

    expect(runner.calls[0]).toEqual({
      command: 'gh',
      args: ['api', '/user/repos?affiliation=owner&per_page=100&page=1'],
      shell: false,
      timeoutMs: 30_000,
      maxBytes: 33_554_432,
    });
    expect(runner.spawnCalls[0]?.options).toEqual({
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });

  it.each([
    { endpoint: '/repos/x/y/hooks', page: 1 },
    { endpoint: '/graphql', page: 1 },
    { endpoint: '/alias/api', page: 1 },
    { endpoint: '/extensions/anything', page: 1 },
    { endpoint: '-X', page: 1 },
    { endpoint: '/repos/fatalatra/repo/hooks', page: 1 },
    { endpoint: '/repos/fatalatra/repo%2Fescape', page: 1 },
    { endpoint: '/repos/fatalatra/%2E%2E', page: 1 },
    { endpoint: '/repos/fatalatra/repo/git/trees/%2E%2E%2Fmain', page: 1 },
    { endpoint: '/repos/fatalatra/repo/git/trees/main%3Frecursive%3D0', page: 1 },
    { endpoint: '/user?per_page=999', page: 1 },
    { endpoint: '/user/repos', page: 4 },
    { endpoint: '/repos/fatalatra/repo/commits', page: 22 },
  ] satisfies GhGetRequest[])('rejects non-allowlisted or unbounded request $endpoint', async (request) => {
    const runner = new FakeGhRunner();
    await expect(runner.runGet(request, signal())).rejects.toThrow(/endpoint/i);
    expect(runner.calls).toHaveLength(0);
  });

  it('rejects runtime method overrides and arbitrary argument fields', async () => {
    const runner = new FakeGhRunner();
    const maliciousRequests = [
      { endpoint: '/user', page: 1, method: 'POST' },
      { endpoint: '/user', page: 1, args: ['-X', 'DELETE'] },
      { endpoint: '/user', page: 1, hostname: 'evil.example' },
    ];
    for (const request of maliciousRequests) {
      await expect(runner.runGet(request as GhGetRequest, signal())).rejects.toThrow(/endpoint/i);
    }
    expect(runner.calls).toHaveLength(0);
  });

  it.each([
    ['transport', { spawnError: new Error('synthetic transport failure') }],
    ['HTTP 5xx', { stderr: ['gh: HTTP 503'], exitCode: 1 }],
    ['rate limit', { stderr: ['gh: HTTP 403: API rate limit exceeded'], exitCode: 1 }],
  ] satisfies [string, FakeProcessScenario][])('retries %s once after exactly 750ms', async (_name, firstFailure) => {
    const delays: number[] = [];
    const runner = new FakeGhRunner(
      (_endpoint, invocation) => invocation === 0 ? firstFailure : { json: { login: 'fatalatra' } },
      { delay: async (milliseconds) => { delays.push(milliseconds); } },
    );

    await expect(runner.runGet({ endpoint: '/user', page: 1 }, signal())).resolves.toEqual({ login: 'fatalatra' });
    expect(runner.calls).toHaveLength(2);
    expect(delays).toEqual([750]);
  });

  it.each([
    ['authentication', { stderr: ['gh: HTTP 401 unauthorized'], exitCode: 1 }],
    ['ordinary client error', { stderr: ['gh: HTTP 404 not found'], exitCode: 1 }],
    ['invalid JSON', { stdout: ['not-json'], exitCode: 0 }],
  ] satisfies [string, FakeProcessScenario][])('does not retry %s failures', async (_name, failure) => {
    const delays: number[] = [];
    const runner = new FakeGhRunner(
      () => failure,
      { delay: async (milliseconds) => { delays.push(milliseconds); } },
    );

    await expect(runner.runGet({ endpoint: '/user', page: 1 }, signal())).rejects.toBeInstanceOf(GhRunnerError);
    expect(runner.calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it.each([
    ['auth with a trailing arbitrary number', ['gh: HTTP 401 unauthorized correlation 503'], 401],
    ['auth with a later HTTP status', ['gh: HTTP 401 unauthorized HTTP 503'], 401],
    ['chunk-split auth with a later status', ['gh: HT', 'TP 401 unauthorized HT', 'TP 503'], 401],
    ['forbidden with a trailing server number', ['gh: HTTP 403 forbidden trace 503'], 403],
    ['ordinary 4xx with a later server status', ['gh: HTTP 404 not found HTTP 503'], 404],
  ] satisfies [string, string[], number][])('keeps the first authoritative terminal status for %s', async (_name, stderr, statusCode) => {
    const delays: number[] = [];
    const runner = new FakeGhRunner(
      (_endpoint, invocation) => invocation === 0
        ? { stderr, exitCode: 1 }
        : { json: { login: 'fatalatra' } },
      { delay: async (milliseconds) => { delays.push(milliseconds); } },
    );

    const result = await runner.runGet({ endpoint: '/user', page: 1 }, signal()).catch((error: unknown) => error);
    expect(result).toMatchObject({
      name: 'GhRunnerError',
      kind: 'http',
      statusCode,
      retryable: false,
    });
    expect(runner.calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it('does not treat an arbitrary three-digit stderr value as an HTTP status', async () => {
    const delays: number[] = [];
    const runner = new FakeGhRunner(
      () => ({ stderr: ['gh: command failed, correlation 503'], exitCode: 1 }),
      { delay: async (milliseconds) => { delays.push(milliseconds); } },
    );

    const result = await runner.runGet({ endpoint: '/user', page: 1 }, signal()).catch((error: unknown) => error);
    expect(result).toMatchObject({ kind: 'process', retryable: false });
    expect((result as GhRunnerError).statusCode).toBeUndefined();
    expect(runner.calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it.each([
    ['server error before later auth text', ['gh: HTTP 503 upstream HTTP 401']],
    ['rate limit before later auth text', ['gh: HT', 'TP 429 throttled HTTP 401']],
  ] satisfies [string, string[]][])('retries the first authoritative retryable status for %s', async (_name, stderr) => {
    const delays: number[] = [];
    const runner = new FakeGhRunner(
      (_endpoint, invocation) => invocation === 0
        ? { stderr, exitCode: 1 }
        : { json: { login: 'fatalatra' } },
      { delay: async (milliseconds) => { delays.push(milliseconds); } },
    );

    await expect(runner.runGet({ endpoint: '/user', page: 1 }, signal())).resolves.toEqual({ login: 'fatalatra' });
    expect(runner.calls).toHaveLength(2);
    expect(delays).toEqual([750]);
  });

  it('never retains raw stderr in errors or diagnostics', async () => {
    const sentinel = 'RAW-SECRET-STDERR-SENTINEL';
    const diagnostics: GhDiagnostic[] = [];
    const runner = new FakeGhRunner(
      () => ({ stderr: [`gh: HTTP 404 ${sentinel}`], exitCode: 1 }),
      { onDiagnostic: (diagnostic) => { diagnostics.push(diagnostic); } },
    );

    const error = await runner.runGet({ endpoint: '/user', page: 1 }, signal()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(GhRunnerError);
    expect(String(error)).not.toContain(sentinel);
    expect(JSON.stringify(error)).not.toContain(sentinel);
    expect(JSON.stringify(diagnostics)).not.toContain(sentinel);
    expect(Object.keys(error as object)).not.toContain('stderr');
    expect(diagnostics).toEqual([
      expect.objectContaining({ endpointClass: 'auth', outcome: 'http-error', exitCode: 1 }),
    ]);
  });

  it('keeps late process and stream errors safe after caller abort until terminal cleanup', async () => {
    const delays: number[] = [];
    const harness = createSpawnHarness(() => ({ hold: true }));
    const runner = new GhRunner({
      spawn: harness.spawn,
      delay: async (milliseconds) => { delays.push(milliseconds); },
    });
    const controller = new AbortController();
    const pending = runner.runGet({ endpoint: '/user', page: 1 }, controller.signal);
    let settlements = 0;
    void pending.then(() => { settlements += 1; }, () => { settlements += 1; });
    await settle();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(harness.calls).toHaveLength(1);
    const child = harness.calls[0]!.child;
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(emitLateErrors(child)).toEqual([]);
    await settle();
    expect(settlements).toBe(1);
    expect(delays).toEqual([]);
    finishChild(child);
    expectTerminalCleanup(child);
  });

  it('keeps late process and stream errors safe after overflow until terminal cleanup', async () => {
    const diagnostics: GhDiagnostic[] = [];
    const harness = createSpawnHarness(() => ({
      stdout: [Buffer.alloc(33_554_432, 0x20), Buffer.from('x')],
      exitCode: 0,
      holdAfterOutput: true,
    }));
    const runner = new GhRunner({
      spawn: harness.spawn,
      delay: async () => { throw new Error('overflow must not retry'); },
      onDiagnostic: (diagnostic) => { diagnostics.push(diagnostic); },
    });

    const pending = runner.runGet({ endpoint: '/user', page: 1 }, signal());
    let settlements = 0;
    void pending.then(() => { settlements += 1; }, () => { settlements += 1; });
    await expect(pending).rejects.toMatchObject({ kind: 'overflow' });
    expect(harness.calls).toHaveLength(1);
    const child = harness.calls[0]!.child;
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(emitLateErrors(child)).toEqual([]);
    await settle();
    expect(settlements).toBe(1);
    expect(diagnostics.at(-1)).toEqual(expect.objectContaining({ outcome: 'overflow', retryable: false }));
    finishChild(child);
    expectTerminalCleanup(child);
  });

  it('keeps late process and stream errors safe after both timeout attempts until terminal cleanup', async () => {
    vi.useFakeTimers();
    const delays: number[] = [];
    const harness = createSpawnHarness(() => ({ hold: true }));
    const runner = new GhRunner({
      spawn: harness.spawn,
      delay: async (milliseconds) => { delays.push(milliseconds); },
    });
    const pending = runner.runGet({ endpoint: '/user', page: 1 }, signal());
    let settlements = 0;
    void pending.then(() => { settlements += 1; }, () => { settlements += 1; });
    const rejection = expect(pending).rejects.toMatchObject({ kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    await rejection;
    expect(harness.calls).toHaveLength(2);
    expect(delays).toEqual([750]);
    expect(harness.calls.map((call) => call.child.killSignals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    for (const call of harness.calls) expect(emitLateErrors(call.child)).toEqual([]);
    await settle();
    expect(settlements).toBe(1);
    for (const call of harness.calls) {
      finishChild(call.child);
      expectTerminalCleanup(call.child);
    }
  });
});

describe('GithubGateway bounded slices', () => {
  it('accepts only the fatalatra authenticated owner and derives the URL', async () => {
    const accepted = new GithubGateway(new FakeGhRunner(() => ({
      json: { login: 'FATALATRA', email: 'must-not-be-retained@example.test' },
    })));
    await expect(accepted.getAuthenticatedUser(signal())).resolves.toEqual({
      login: 'fatalatra',
      url: 'https://github.com/fatalatra',
    });

    const rejected = new GithubGateway(new FakeGhRunner(() => ({ json: { login: 'someone-else' } })));
    await expect(rejected.getAuthenticatedUser(signal())).rejects.toThrow(/owner/i);
  });

  it('filters repository owners case-insensitively and never retains API URLs', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument.endsWith('page=1')) return {
        json: [
          rawRepository(1, { owner: { login: 'FATALATRA' } }),
          rawRepository(2, { owner: { login: 'other-owner' } }),
        ],
      };
      return { json: [] };
    });
    const result = await new GithubGateway(runner).listOwnedRepositories(signal());

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ owner: 'fatalatra', name: 'memory-explorer' });
    expect(result.items[0]?.url).toBe('https://github.com/fatalatra/memory-explorer');
    expect(JSON.stringify(result)).not.toContain('untrusted.example');
  });

  it('retains a repository while counting one unsafe optional description omission', async () => {
    const marker = 'RAW-DESCRIPTION-MARKER';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { description: `password=${marker}` })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 0 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ name: 'memory-explorer', safetyOmitted: 1 });
    expect(result.items[0]).not.toHaveProperty('description');
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('retains a repository while counting one unsafe optional language omission', async () => {
    const marker = 'RAW-LANGUAGE-MARKER';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { language: `token=${marker}` })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 0 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ name: 'memory-explorer', safetyOmitted: 1 });
    expect(result.items[0]).not.toHaveProperty('language');
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('retains safe topics while counting each unsafe topic item omission', async () => {
    const marker = 'RAW-TOPIC-ITEM-MARKER';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { topics: ['memory', `server=${marker}`, 'visualization'] })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 0 });
    expect(result.items[0]).toMatchObject({
      name: 'memory-explorer',
      topics: ['memory', 'visualization'],
      safetyOmitted: 1,
    });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('retains a repository while counting a malformed topics field once', async () => {
    const marker = 'RAW-TOPICS-FIELD-MARKER';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { topics: `password=${marker}` })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 0 });
    expect(result.items[0]).toMatchObject({
      name: 'memory-explorer',
      topics: [],
      safetyOmitted: 1,
    });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('retains at most 50 topics and counts every over-cap topic omission', async () => {
    const topics = Array.from({ length: 52 }, (_, index) => `safe-topic-${index}`);
    topics[50] = 'OVER-CAP-MARKER-50';
    topics[51] = 'OVER-CAP-MARKER-51';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { topics })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 0 });
    expect(result.items[0]?.topics).toHaveLength(50);
    expect(result.items[0]?.safetyOmitted).toBe(2);
    expect(JSON.stringify(result)).not.toContain('OVER-CAP-MARKER');
  });

  it('still omits the whole repository when a required identity is unsafe', async () => {
    const marker = 'RAW-IDENTITY-MARKER';
    const runner = new FakeGhRunner((apiArgument) => apiArgument.endsWith('page=1')
      ? { json: [rawRepository(1, { name: `password=${marker}` })] }
      : { json: [] });

    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result).toMatchObject({ retrieval: 'complete', omitted: 1, items: [] });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('caps repositories at 200 and probes one page to classify a true partial', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      const page = Number(new URL(`https://api.invalid${apiArgument}`).searchParams.get('page'));
      if (page === 1) return { json: Array.from({ length: 100 }, (_, index) => rawRepository(index + 1)) };
      if (page === 2) return { json: Array.from({ length: 100 }, (_, index) => rawRepository(index + 101)) };
      return { json: [rawRepository(201)] };
    });
    const result = await new GithubGateway(runner).listOwnedRepositories(signal());

    expect(result.items).toHaveLength(200);
    expect(result.retrieval).toBe('partial');
    expect(result.omitted).toBeGreaterThanOrEqual(1);
    expect(runner.calls.at(-1)?.args[1]).toContain('page=3');
  });

  it('classifies an exact 200-repository terminal cap as complete', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      const page = Number(new URL(`https://api.invalid${apiArgument}`).searchParams.get('page'));
      if (page <= 2) return {
        json: Array.from({ length: 100 }, (_, index) => rawRepository(index + ((page - 1) * 100) + 1)),
      };
      return { json: [] };
    });
    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result.items).toHaveLength(200);
    expect(result.retrieval).toBe('complete');
  });

  it('uses the metadata default branch with canonical component encoding and retains only allowlisted fields', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') {
        return { json: rawRepository(1, { default_branch: 'feature/launch-v2' }) };
      }
      if (apiArgument.includes('/git/trees/')) return { json: rawTree() };
      if (apiArgument.includes('/commits?')) return { json: [rawCommit()] };
      if (apiArgument.includes('/issues?')) return {
        json: [rawIssue(1), rawIssue(2, { pull_request: { url: 'https://api.github.com/pulls/2' } })],
      };
      if (apiArgument.includes('/pulls?')) return { json: [rawPullRequest()] };
      return { json: [] };
    });
    const slice = await new GithubGateway(runner).getRepositorySlice(repositoryInput(), signal());

    expect(runner.calls.map((call) => call.args[1])).toEqual([
      '/repos/fatalatra/memory-explorer',
      '/repos/fatalatra/memory-explorer/git/trees/feature%2Flaunch-v2?recursive=1',
      '/repos/fatalatra/memory-explorer/commits?per_page=100&page=1',
      '/repos/fatalatra/memory-explorer/issues?state=all&per_page=100&page=1',
      '/repos/fatalatra/memory-explorer/pulls?state=all&per_page=100&page=1',
    ]);
    expect(slice.repository.defaultBranch).toBe('feature/launch-v2');
    expect(slice.tree.items[0]).toEqual({
      path: 'src/index.ts',
      type: 'blob',
      sha: 'c'.repeat(40),
      size: 123,
    });
    expect(slice.commits.items[0]).toEqual({
      sha: rawCommit().sha,
      title: 'Commit 1',
      timestamp: '2026-07-10T10:00:00Z',
      url: `https://github.com/fatalatra/memory-explorer/commit/${String(rawCommit().sha)}`,
    });
    expect(slice.issues.items).toHaveLength(1);
    expect(slice.pullRequests.items).toHaveLength(1);
    const serialized = JSON.stringify(slice);
    expect(serialized).not.toContain('This body must not be retained');
    expect(serialized).not.toContain('private@example.test');
    expect(serialized).not.toContain('untrusted.example');
  });

  it('marks a truncated recursive tree partial', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
      if (apiArgument.includes('/git/trees/')) return { json: rawTree({ truncated: true }) };
      return { json: [] };
    });
    const slice = await new GithubGateway(runner).getRepositorySlice(repositoryInput(), signal());
    expect(slice.tree.retrieval).toBe('partial');
  });

  it('retains numeric hexadecimal object IDs as machine fields', async () => {
    const numericSha = '1'.repeat(40);
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
      if (apiArgument.includes('/git/trees/')) return {
        json: rawTree({
          sha: numericSha,
          tree: [{ path: 'src/numeric.ts', type: 'blob', sha: numericSha, size: 1 }],
        }),
      };
      if (apiArgument.includes('/commits?')) return {
        json: [{ ...rawCommit(), sha: numericSha }],
      };
      return { json: [] };
    });
    const slice = await new GithubGateway(runner).getRepositorySlice(repositoryInput(), signal());
    expect(slice.tree.items[0]?.sha).toBe(numericSha);
    expect(slice.commits.items[0]?.sha).toBe(numericSha);
  });

  it('omits repository rows with impossible calendar timestamps', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument.endsWith('page=1')) return {
        json: [rawRepository(1, { created_at: '2026-02-31T00:00:00Z' })],
      };
      return { json: [] };
    });
    const result = await new GithubGateway(runner).listOwnedRepositories(signal());
    expect(result.items).toEqual([]);
    expect(result.omitted).toBe(1);
  });

  it('manually paginates commits, issues, and pulls at their exact caps', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
      if (apiArgument.includes('/git/trees/')) return { json: rawTree({ tree: [] }) };
      const page = Number(new URL(`https://api.invalid${apiArgument}`).searchParams.get('page'));
      if (apiArgument.includes('/commits?')) {
        if (page <= 20) return { json: Array.from({ length: 100 }, (_, index) => rawCommit(((page - 1) * 100) + index + 1)) };
        return { json: [rawCommit(2001)] };
      }
      if (apiArgument.includes('/issues?')) {
        if (page <= 10) return { json: Array.from({ length: 100 }, (_, index) => rawIssue(((page - 1) * 100) + index + 1)) };
        return { json: [] };
      }
      if (apiArgument.includes('/pulls?')) return { json: [rawPullRequest()] };
      return { json: [] };
    });
    const slice = await new GithubGateway(runner).getRepositorySlice(repositoryInput(), signal());

    expect(slice.commits).toMatchObject({ retrieval: 'partial', omitted: 1 });
    expect(slice.commits.items).toHaveLength(2_000);
    expect(slice.issues.retrieval).toBe('complete');
    expect(slice.issues.items).toHaveLength(1_000);
    expect(slice.pullRequests.retrieval).toBe('complete');
    expect(runner.calls.some((call) => call.args[1]?.includes('/commits?per_page=100&page=21'))).toBe(true);
    expect(runner.calls.some((call) => call.args[1]?.includes('/issues?state=all&per_page=100&page=11'))).toBe(true);
  });

  it('maps a tree buffer overflow to partial and an ordinary API failure to a failed class', async () => {
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
      if (apiArgument.includes('/git/trees/')) return {
        stdout: [Buffer.alloc(33_554_433, 0x78)],
      };
      if (apiArgument.includes('/commits?')) return { json: [] };
      if (apiArgument.includes('/issues?')) return { stderr: ['gh: HTTP 404 not found'], exitCode: 1 };
      if (apiArgument.includes('/pulls?')) return { json: [] };
      return { json: [] };
    });
    const slice = await new GithubGateway(runner).getRepositorySlice(repositoryInput(), signal());
    expect(slice.tree).toMatchObject({ retrieval: 'partial', items: [] });
    expect(slice.issues).toMatchObject({ retrieval: 'failed', items: [] });
    expect(JSON.stringify(slice.issues)).not.toContain('not found');
  });

  it('propagates cancellation and starts no later entity classes', async () => {
    const controller = new AbortController();
    const runner = new FakeGhRunner((apiArgument) => {
      if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
      if (apiArgument.includes('/git/trees/')) {
        queueMicrotask(() => { controller.abort(); });
        return { hold: true };
      }
      return { json: [] };
    });
    const gateway = new GithubGateway(runner);
    await expect(gateway.getRepositorySlice(repositoryInput(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(runner.calls.map((call) => call.args[1])).toEqual([
      '/repos/fatalatra/memory-explorer',
      '/repos/fatalatra/memory-explorer/git/trees/main?recursive=1',
    ]);
  });
});
