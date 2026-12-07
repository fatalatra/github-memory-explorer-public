import { spawn as spawnProcess } from 'node:child_process';
import { REFRESH_SCOPE_V1 } from '../../shared/refresh-scope';

export interface GhGetRequest {
  readonly endpoint: string;
  readonly page: number;
}

export interface GhCallRecord {
  readonly command: 'gh';
  readonly args: readonly string[];
  readonly shell: false;
  readonly timeoutMs: 30_000;
  readonly maxBytes: 33_554_432;
}

export type GhEndpointClass =
  | 'auth'
  | 'repositories'
  | 'metadata'
  | 'tree'
  | 'commits'
  | 'issues'
  | 'pullRequests';

export type GhRunnerErrorKind =
  | 'endpoint'
  | 'transport'
  | 'timeout'
  | 'overflow'
  | 'http'
  | 'process'
  | 'parse';

export type GhDiagnosticOutcome =
  | 'success'
  | 'transport-error'
  | 'timeout'
  | 'overflow'
  | 'http-error'
  | 'process-error'
  | 'parse-error'
  | 'cancelled';

export interface GhDiagnostic {
  readonly endpointClass: GhEndpointClass;
  readonly durationMs: number;
  readonly attempt: number;
  readonly outcome: GhDiagnosticOutcome;
  readonly recordCount: number;
  readonly exitCode: number | null;
  readonly retryable: boolean;
  readonly rateLimited: boolean;
}

export interface GhSpawnOptions {
  readonly shell: false;
  readonly windowsHide: true;
  readonly stdio: readonly ['ignore', 'pipe', 'pipe'];
}

export interface GhReadableStream {
  on(event: 'data', listener: (chunk: Buffer | string) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  removeListener(event: 'data', listener: (chunk: Buffer | string) => void): this;
  removeListener(event: 'error', listener: (error: Error) => void): this;
}

export interface GhChildProcess {
  readonly stdout: GhReadableStream;
  readonly stderr: GhReadableStream;
  on(event: 'error', listener: (error: Error) => void): this;
  once(event: 'close', listener: (exitCode: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: 'error', listener: (error: Error) => void): this;
  removeListener(event: 'close', listener: (exitCode: number | null, signal: NodeJS.Signals | null) => void): this;
  removeListener(event: 'error', listener: (error: Error) => void): this;
  kill(signal?: NodeJS.Signals): boolean;
}

export type GhSpawn = (
  command: string,
  args: readonly string[],
  options: GhSpawnOptions,
) => GhChildProcess;

export interface GhRunnerLike {
  runGet(request: GhGetRequest, signal: AbortSignal): Promise<unknown>;
}

export interface GhRunnerOptions {
  readonly spawn?: GhSpawn;
  readonly delay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly onDiagnostic?: (diagnostic: GhDiagnostic) => void;
}

export class GhRunnerError extends Error {
  constructor(
    message: string,
    readonly kind: GhRunnerErrorKind,
    readonly exitCode: number | null,
    readonly retryable: boolean,
    readonly rateLimited: boolean,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'GhRunnerError';
  }
}

interface ValidatedRequest {
  readonly endpointClass: GhEndpointClass;
  readonly apiArgument: string;
}

interface StderrSummary {
  readonly statusCode?: number;
  readonly rateLimited: boolean;
}

const EXACT_REQUEST_FIELDS = new Set(['endpoint', 'page']);
const STATUS_PATTERNS = [
  Buffer.from('rate limit', 'ascii'),
  Buffer.from('secondary rate', 'ascii'),
] as const;

class StderrClassifier {
  private httpState = 0;
  private httpStatusValue = 0;
  private previousWasTokenByte = false;
  private statusCode: number | undefined;
  private readonly patternOffsets = STATUS_PATTERNS.map(() => 0);
  private rateLimited = false;

  push(chunk: Buffer | string): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    for (const rawByte of bytes) {
      const byte = rawByte >= 65 && rawByte <= 90 ? rawByte + 32 : rawByte;
      if (this.statusCode === undefined) this.advanceHttpStatus(byte);
      for (const [index, pattern] of STATUS_PATTERNS.entries()) {
        const offset = this.patternOffsets[index];
        if (byte === pattern[offset]) {
          const nextOffset = offset + 1;
          if (nextOffset === pattern.length) {
            this.rateLimited = true;
            this.patternOffsets[index] = 0;
          } else {
            this.patternOffsets[index] = nextOffset;
          }
        } else {
          this.patternOffsets[index] = byte === pattern[0] ? 1 : 0;
        }
      }
      this.previousWasTokenByte = this.isTokenByte(byte);
    }
  }

  summarize(): StderrSummary {
    if (this.statusCode === undefined && this.httpState === 8) this.commitHttpStatus();
    return {
      statusCode: this.statusCode,
      rateLimited: this.rateLimited || this.statusCode === 429,
    };
  }

  private advanceHttpStatus(byte: number): void {
    if (this.httpState === 0) {
      if (byte === 104 && !this.previousWasTokenByte) this.httpState = 1;
      return;
    }
    if (this.httpState === 1 && byte === 116) {
      this.httpState = 2;
      return;
    }
    if (this.httpState === 2 && byte === 116) {
      this.httpState = 3;
      return;
    }
    if (this.httpState === 3 && byte === 112) {
      this.httpState = 4;
      return;
    }
    if (this.httpState === 4 && (byte === 32 || byte === 9)) {
      this.httpState = 5;
      return;
    }
    if (this.httpState === 5) {
      if (byte === 32 || byte === 9) return;
      if (this.isDigit(byte)) {
        this.httpStatusValue = byte - 48;
        this.httpState = 6;
        return;
      }
      this.restartHttpStatus(byte);
      return;
    }
    if ((this.httpState === 6 || this.httpState === 7) && this.isDigit(byte)) {
      this.httpStatusValue = (this.httpStatusValue * 10) + (byte - 48);
      this.httpState += 1;
      return;
    }
    if (this.httpState === 8 && !this.isTokenByte(byte)) {
      this.commitHttpStatus();
      return;
    }
    this.restartHttpStatus(byte);
  }

  private restartHttpStatus(byte: number): void {
    this.httpState = byte === 104 && !this.previousWasTokenByte ? 1 : 0;
    this.httpStatusValue = 0;
  }

  private commitHttpStatus(): void {
    if (this.httpStatusValue >= 400 && this.httpStatusValue <= 599) {
      this.statusCode = this.httpStatusValue;
    }
    this.httpState = 0;
    this.httpStatusValue = 0;
  }

  private isDigit(byte: number): boolean {
    return byte >= 48 && byte <= 57;
  }

  private isTokenByte(byte: number): boolean {
    return this.isDigit(byte) || (byte >= 97 && byte <= 122) || byte === 95;
  }
}

function endpointError(): GhRunnerError {
  return new GhRunnerError(
    'endpoint request is not allowlisted',
    'endpoint',
    null,
    false,
    false,
  );
}

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function decodeCanonicalComponent(raw: string, kind: 'repository' | 'ref'): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw endpointError();
  }
  if (encodeURIComponent(decoded) !== raw) throw endpointError();
  if (kind === 'repository') {
    if (!/^[A-Za-z0-9._-]{1,100}$/u.test(decoded) || decoded === '.' || decoded === '..') {
      throw endpointError();
    }
    return decoded;
  }
  if (decoded.length === 0 || decoded.length > 255
    || /[\u0000-\u0020\u007f~^:?*\[\\%]/u.test(decoded)
    || decoded.includes('..')
    || decoded.includes('@{')
    || decoded.includes('//')
    || decoded.startsWith('/')
    || decoded.endsWith('/')
    || decoded.startsWith('.')
    || decoded.endsWith('.')
    || decoded.split('/').some((segment) => segment.length === 0 || segment.endsWith('.lock'))) {
    throw endpointError();
  }
  return decoded;
}

function assertPage(page: unknown, maximum: number): asserts page is number {
  if (!Number.isSafeInteger(page) || (page as number) < 1 || (page as number) > maximum) {
    throw endpointError();
  }
}

function validateRequest(value: GhGetRequest): ValidatedRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw endpointError();
  const keys = Object.keys(value);
  if (keys.length !== EXACT_REQUEST_FIELDS.size
    || keys.some((key) => !EXACT_REQUEST_FIELDS.has(key))) throw endpointError();
  if (typeof value.endpoint !== 'string') throw endpointError();

  if (value.endpoint === '/user') {
    assertPage(value.page, 1);
    return { endpointClass: 'auth', apiArgument: '/user' };
  }
  if (value.endpoint === '/user/repos') {
    const maximum = Math.ceil(REFRESH_SCOPE_V1.maxRepositories / 100) + 1;
    assertPage(value.page, maximum);
    return {
      endpointClass: 'repositories',
      apiArgument: `/user/repos?affiliation=owner&per_page=100&page=${value.page}`,
    };
  }

  const match = /^\/repos\/fatalatra\/([^/?#]+)(?:\/(git\/trees\/([^/?#]+)|commits|issues|pulls))?$/u.exec(value.endpoint);
  if (!match) throw endpointError();
  decodeCanonicalComponent(match[1], 'repository');
  const suffix = match[2];
  if (suffix === undefined) {
    assertPage(value.page, 1);
    return { endpointClass: 'metadata', apiArgument: value.endpoint };
  }
  if (suffix.startsWith('git/trees/')) {
    assertPage(value.page, 1);
    decodeCanonicalComponent(match[3], 'ref');
    return { endpointClass: 'tree', apiArgument: `${value.endpoint}?recursive=1` };
  }
  if (suffix === 'commits') {
    assertPage(value.page, REFRESH_SCOPE_V1.commits.pages + 1);
    return {
      endpointClass: 'commits',
      apiArgument: `${value.endpoint}?per_page=${REFRESH_SCOPE_V1.commits.perPage}&page=${value.page}`,
    };
  }
  if (suffix === 'issues') {
    assertPage(value.page, REFRESH_SCOPE_V1.issues.pages + 1);
    return {
      endpointClass: 'issues',
      apiArgument: `${value.endpoint}?state=all&per_page=${REFRESH_SCOPE_V1.issues.perPage}&page=${value.page}`,
    };
  }
  assertPage(value.page, REFRESH_SCOPE_V1.pullRequests.pages + 1);
  return {
    endpointClass: 'pullRequests',
    apiArgument: `${value.endpoint}?state=all&per_page=${REFRESH_SCOPE_V1.pullRequests.perPage}&page=${value.page}`,
  };
}

function defaultDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function processError(
  exitCode: number | null,
  summary: StderrSummary,
): GhRunnerError {
  const terminalClientError = summary.statusCode !== undefined
    && summary.statusCode >= 400
    && summary.statusCode < 500
    && summary.statusCode !== 429
    && !(summary.statusCode === 403 && summary.rateLimited);
  const retryable = !terminalClientError && (
    summary.rateLimited
    || (summary.statusCode !== undefined && summary.statusCode >= 500)
  );
  return new GhRunnerError(
    summary.statusCode === undefined ? 'gh GET process failed' : 'gh GET HTTP request failed',
    summary.statusCode === undefined ? 'process' : 'http',
    exitCode,
    retryable,
    summary.rateLimited,
    summary.statusCode,
  );
}

export class GhRunner implements GhRunnerLike {
  private readonly spawn: GhSpawn;
  private readonly delay: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  private readonly onDiagnostic?: (diagnostic: GhDiagnostic) => void;

  constructor(options: GhRunnerOptions = {}) {
    this.spawn = options.spawn ?? (spawnProcess as unknown as GhSpawn);
    this.delay = options.delay ?? defaultDelay;
    this.onDiagnostic = options.onDiagnostic;
  }

  async runGet(request: GhGetRequest, signal: AbortSignal): Promise<unknown> {
    const validated = validateRequest(request);
    if (signal.aborted) throw abortError();
    for (let attempt = 0; attempt <= REFRESH_SCOPE_V1.retryCount; attempt += 1) {
      try {
        return await this.runAttempt(validated, signal, attempt + 1);
      } catch (error) {
        if (isAbortError(error)) throw error;
        const runnerError = error instanceof GhRunnerError ? error : new GhRunnerError(
          'gh GET transport failed', 'transport', null, true, false,
        );
        if (!runnerError.retryable || attempt === REFRESH_SCOPE_V1.retryCount) throw runnerError;
        await this.delay(REFRESH_SCOPE_V1.retryDelayMs, signal);
      }
    }
    throw new GhRunnerError('gh GET failed', 'process', null, false, false);
  }

  private runAttempt(
    request: ValidatedRequest,
    signal: AbortSignal,
    attempt: number,
  ): Promise<unknown> {
    if (signal.aborted) return Promise.reject(abortError());
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      let child: GhChildProcess;
      try {
        child = this.spawn('gh', ['api', request.apiArgument], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        const error = new GhRunnerError('gh GET transport failed', 'transport', null, true, false);
        this.emitDiagnostic(request.endpointClass, startedAt, attempt, 'transport-error', 0, error);
        reject(error);
        return;
      }

      let settled = false;
      let stdoutBytes = 0;
      let stdoutChunks: Buffer[] = [];
      const stderr = new StderrClassifier();

      const settleCleanup = (): void => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
        child.stdout.removeListener('data', onStdout);
        child.stderr.removeListener('data', onStderr);
      };
      const terminalCleanup = (): void => {
        child.removeListener('close', onClose);
        child.removeListener('error', onChildError);
        child.stdout.removeListener('error', onStreamError);
        child.stderr.removeListener('error', onStreamError);
      };
      const kill = (): void => {
        try {
          child.kill('SIGTERM');
        } catch {
          // The process has already exited; cleanup is still complete.
        }
      };
      const fail = (
        error: Error,
        outcome: GhDiagnosticOutcome,
        shouldKill: boolean,
        terminal = false,
      ): void => {
        if (settled) return;
        settled = true;
        settleCleanup();
        stdoutChunks = [];
        stdoutBytes = 0;
        if (shouldKill) kill();
        if (terminal) terminalCleanup();
        if (error instanceof GhRunnerError) {
          this.emitDiagnostic(request.endpointClass, startedAt, attempt, outcome, 0, error);
        } else {
          this.emitDiagnostic(request.endpointClass, startedAt, attempt, outcome, 0, undefined);
        }
        reject(error);
      };
      const onAbort = (): void => {
        fail(abortError(), 'cancelled', true);
      };
      const onStdout = (chunk: Buffer | string): void => {
        if (settled) return;
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        if (bytes.byteLength > REFRESH_SCOPE_V1.responseBytes - stdoutBytes) {
          fail(new GhRunnerError(
            'gh GET response exceeded the byte limit',
            'overflow',
            null,
            false,
            false,
          ), 'overflow', true);
          return;
        }
        stdoutBytes += bytes.byteLength;
        stdoutChunks.push(bytes);
      };
      const onStderr = (chunk: Buffer | string): void => {
        if (!settled) stderr.push(chunk);
      };
      const onStreamError = (): void => {
        fail(new GhRunnerError('gh GET transport failed', 'transport', null, true, false), 'transport-error', true);
      };
      const onChildError = (): void => {
        fail(new GhRunnerError('gh GET transport failed', 'transport', null, true, false), 'transport-error', true);
      };
      const onClose = (exitCode: number | null, closeSignal: NodeJS.Signals | null): void => {
        if (settled) {
          terminalCleanup();
          return;
        }
        if (exitCode !== 0 || closeSignal !== null) {
          const error = closeSignal === null
            ? processError(exitCode, stderr.summarize())
            : new GhRunnerError('gh GET transport failed', 'transport', exitCode, true, false);
          fail(
            error,
            error.kind === 'http' ? 'http-error' : error.kind === 'transport' ? 'transport-error' : 'process-error',
            false,
            true,
          );
          return;
        }
        const bytes = Buffer.concat(stdoutChunks, stdoutBytes);
        stdoutChunks = [];
        stdoutBytes = 0;
        let parsed: unknown;
        try {
          parsed = JSON.parse(bytes.toString('utf8')) as unknown;
        } catch {
          fail(new GhRunnerError('gh GET returned invalid JSON', 'parse', 0, false, false), 'parse-error', false, true);
          return;
        }
        settled = true;
        settleCleanup();
        terminalCleanup();
        const recordCount = Array.isArray(parsed) ? parsed.length : 1;
        this.emitDiagnostic(request.endpointClass, startedAt, attempt, 'success', recordCount, undefined, 0);
        resolve(parsed);
      };

      const timeout = setTimeout(() => {
        fail(new GhRunnerError('gh GET timed out', 'timeout', null, true, false), 'timeout', true);
      }, REFRESH_SCOPE_V1.requestTimeoutMs);
      child.once('close', onClose);
      child.on('error', onChildError);
      child.stdout.on('data', onStdout);
      child.stdout.on('error', onStreamError);
      child.stderr.on('data', onStderr);
      child.stderr.on('error', onStreamError);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private emitDiagnostic(
    endpointClass: GhEndpointClass,
    startedAt: number,
    attempt: number,
    outcome: GhDiagnosticOutcome,
    recordCount: number,
    error?: GhRunnerError,
    exitCode: number | null = error?.exitCode ?? null,
  ): void {
    if (!this.onDiagnostic) return;
    const diagnostic: GhDiagnostic = Object.freeze({
      endpointClass,
      durationMs: Math.max(0, Date.now() - startedAt),
      attempt,
      outcome,
      recordCount,
      exitCode,
      retryable: error?.retryable ?? false,
      rateLimited: error?.rateLimited ?? false,
    });
    try {
      this.onDiagnostic(diagnostic);
    } catch {
      // Diagnostics are observational and cannot alter refresh behavior.
    }
  }
}
