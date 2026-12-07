import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  GhRunner,
  type GhCallRecord,
  type GhChildProcess,
  type GhDiagnostic,
  type GhSpawn,
  type GhSpawnOptions,
} from '../../src/main/services/gh-runner';

export interface FakeProcessScenario {
  readonly json?: unknown;
  readonly stdout?: readonly (Buffer | string)[];
  readonly stderr?: readonly (Buffer | string)[];
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly spawnError?: Error;
  readonly hold?: boolean;
  readonly holdAfterOutput?: boolean;
}

export interface CapturedSpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: GhSpawnOptions;
  readonly child: FakeGhChildProcess;
}

export type FakeGhResponder = (
  apiArgument: string,
  invocation: number,
) => FakeProcessScenario;

export class FakeGhChildProcess extends EventEmitter implements GhChildProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly killSignals: NodeJS.Signals[] = [];

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killSignals.push(signal);
    return true;
  }
}

export function rawRepository(
  index = 1,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 100 + index,
    name: index === 1 ? 'memory-explorer' : `repository-${index}`,
    owner: { login: 'fatalatra' },
    private: true,
    visibility: 'private',
    default_branch: 'main',
    language: 'TypeScript',
    topics: ['memory', 'visualization'],
    description: 'A safe repository description',
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-07-10T12:00:00Z',
    pushed_at: '2026-07-10T12:00:00Z',
    html_url: 'https://untrusted.example/repository',
    ...overrides,
  };
}

export function rawCommit(index = 1): Record<string, unknown> {
  const sha = index.toString(16).padStart(40, 'a').slice(-40);
  return {
    sha,
    commit: {
      message: `Commit ${index}\nThis body must not be retained`,
      author: { name: 'Private Person', email: 'private@example.test', date: '2026-07-10T10:00:00Z' },
      committer: { date: '2026-07-10T10:00:00Z' },
    },
    author: { login: 'private-login' },
    html_url: 'https://untrusted.example/commit',
  };
}

export function rawIssue(
  index = 1,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    number: index,
    title: `Issue ${index}`,
    state: index % 2 === 0 ? 'closed' : 'open',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-10T00:00:00Z',
    closed_at: index % 2 === 0 ? '2026-07-09T00:00:00Z' : null,
    body: 'This body must not be retained',
    user: { login: 'private-login' },
    html_url: 'https://untrusted.example/issue',
    ...overrides,
  };
}

export function rawPullRequest(index = 1): Record<string, unknown> {
  return {
    number: index,
    title: `Pull request ${index}`,
    state: index % 2 === 0 ? 'closed' : 'open',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-10T00:00:00Z',
    closed_at: index % 2 === 0 ? '2026-07-09T00:00:00Z' : null,
    merged_at: null,
    body: 'This body must not be retained',
    user: { login: 'private-login' },
    requested_reviewers: [{ login: 'private-reviewer' }],
    html_url: 'https://untrusted.example/pull',
  };
}

export function rawTree(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sha: 'b'.repeat(40),
    truncated: false,
    tree: [
      {
        path: 'src/index.ts',
        mode: '100644',
        type: 'blob',
        sha: 'c'.repeat(40),
        size: 123,
        url: 'https://api.github.com/untrusted/raw-url',
      },
    ],
    ...overrides,
  };
}

function defaultResponder(apiArgument: string): FakeProcessScenario {
  if (apiArgument === '/user') return { json: { login: 'fatalatra', email: 'private@example.test' } };
  if (apiArgument === '/user/repos?affiliation=owner&per_page=100&page=1') {
    return { json: [rawRepository()] };
  }
  if (apiArgument.startsWith('/user/repos?')) return { json: [] };
  if (apiArgument === '/repos/fatalatra/memory-explorer') return { json: rawRepository() };
  if (apiArgument.startsWith('/repos/fatalatra/memory-explorer/git/trees/')) return { json: rawTree() };
  if (apiArgument.includes('/commits?')) return { json: [rawCommit()] };
  if (apiArgument.includes('/issues?')) return { json: [rawIssue()] };
  if (apiArgument.includes('/pulls?')) return { json: [rawPullRequest()] };
  return { json: [] };
}

export function createSpawnHarness(
  responder: FakeGhResponder = (apiArgument) => defaultResponder(apiArgument),
): {
  readonly spawn: GhSpawn;
  readonly calls: CapturedSpawnCall[];
} {
  const calls: CapturedSpawnCall[] = [];
  const invocations = new Map<string, number>();

  const spawn: GhSpawn = (command, args, options) => {
    const child = new FakeGhChildProcess();
    const copiedArgs = [...args];
    calls.push({ command, args: copiedArgs, options, child });
    const apiArgument = copiedArgs[1] ?? '';
    const invocation = invocations.get(apiArgument) ?? 0;
    invocations.set(apiArgument, invocation + 1);
    const scenario = responder(apiArgument, invocation);

    queueMicrotask(() => {
      if (scenario.hold) return;
      if (scenario.spawnError) {
        child.emit('error', scenario.spawnError);
        return;
      }
      for (const chunk of scenario.stdout ?? (
        scenario.json === undefined ? [] : [JSON.stringify(scenario.json)]
      )) child.stdout.write(chunk);
      for (const chunk of scenario.stderr ?? []) child.stderr.write(chunk);
      if (scenario.holdAfterOutput) return;
      child.stdout.end();
      child.stderr.end();
      child.emit('close', scenario.exitCode ?? 0, scenario.signal ?? null);
    });
    return child;
  };

  return { spawn, calls };
}

export class FakeGhRunner extends GhRunner {
  private readonly capturedCalls: CapturedSpawnCall[];

  constructor(
    responder?: FakeGhResponder,
    options: {
      readonly delay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
      readonly onDiagnostic?: (diagnostic: GhDiagnostic) => void;
    } = {},
  ) {
    const harness = createSpawnHarness(responder);
    super({
      spawn: harness.spawn,
      delay: options.delay,
      onDiagnostic: options.onDiagnostic,
    });
    this.capturedCalls = harness.calls;
  }

  get calls(): readonly GhCallRecord[] {
    return this.capturedCalls.map((call) => ({
      command: 'gh',
      args: call.args,
      shell: false,
      timeoutMs: 30_000,
      maxBytes: 33_554_432,
    }));
  }

  get spawnCalls(): readonly CapturedSpawnCall[] {
    return this.capturedCalls;
  }
}
