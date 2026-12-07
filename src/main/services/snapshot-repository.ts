import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SnapshotV2 } from '../../shared/contracts';
import { assertSafeSnapshot } from '../../shared/safety';
import { validateSnapshotV2 } from '../../shared/schema';

export type SnapshotRepositoryStep =
  | 'after-write-next'
  | 'after-sync-next-file'
  | 'after-sync-next-directory'
  | 'after-remove-previous'
  | 'after-rename-current-to-previous'
  | 'after-sync-previous-directory'
  | 'after-rename-next-to-current'
  | 'after-sync-current-directory'
  | 'after-verify-current';

export interface SnapshotRepositoryPaths {
  readonly baseDirectory: string;
  readonly snapshotsDirectory: string;
  readonly current: string;
  readonly previous: string;
  readonly diagnostics: string;
  readonly bundled: string;
}

export interface SnapshotRepositoryOptions {
  readonly baseDirectory: string;
  readonly bundledSnapshotPath: string;
  readonly now?: () => Date;
  readonly afterStep?: (step: SnapshotRepositoryStep) => void | Promise<void>;
}

const DIAGNOSTIC_LIMIT_BYTES = 16 * 1024;
const DIAGNOSTIC_EVENTS = new Set(['corrupt-current', 'corrupt-previous']);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const DIRECTORY_SYNC_UNSUPPORTED = new Set([
  'EACCES', 'EBADF', 'EINVAL', 'EISDIR', 'ENOTSUP', 'EPERM', 'UNKNOWN',
]);

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

async function readOptional(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function unlinkOptional(file: string): Promise<boolean> {
  try {
    await fs.unlink(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function readTail(file: string, maximumBytes: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(file, 'r');
    const stat = await handle.stat();
    const length = Math.min(stat.size, maximumBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, Math.max(0, stat.size - length));
    return buffer.toString('utf8');
  } catch (error) {
    if (isMissing(error)) return '';
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function acceptedDiagnosticLine(line: string): string | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.length !== 2 || keys[0] !== 'event' || keys[1] !== 'timestamp') return undefined;
    if (typeof record.event !== 'string' || !DIAGNOSTIC_EVENTS.has(record.event)) return undefined;
    if (typeof record.timestamp !== 'string'
      || !ISO_TIMESTAMP.test(record.timestamp)
      || !Number.isFinite(Date.parse(record.timestamp))) return undefined;
    return JSON.stringify({ timestamp: record.timestamp, event: record.event });
  } catch {
    return undefined;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(directory, 'r');
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === undefined || !DIRECTORY_SYNC_UNSUPPORTED.has(code)) throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function parseAcceptedBytes(bytes: Buffer): SnapshotV2 {
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  const snapshot = validateSnapshotV2(parsed);
  const accepted = assertSafeSnapshot(snapshot);
  if (!accepted.equals(bytes)) throw new Error('snapshot file is not in canonical accepted form');
  return snapshot;
}

function safeTimestamp(now: Date): string {
  return now.toISOString().replace(/[^0-9A-Za-z]/gu, '');
}

function uniqueTempPath(directory: string, prefix: string): string {
  return path.join(directory, `${prefix}-${process.pid}-${randomUUID()}.tmp`);
}

export class SnapshotRepository {
  readonly paths: SnapshotRepositoryPaths;

  private readonly now: () => Date;
  private readonly afterStep?: (step: SnapshotRepositoryStep) => void | Promise<void>;
  private transactionActive = false;

  constructor(options: SnapshotRepositoryOptions) {
    if (typeof options.baseDirectory !== 'string' || options.baseDirectory.length === 0) {
      throw new TypeError('baseDirectory must be a non-empty string');
    }
    if (typeof options.bundledSnapshotPath !== 'string' || options.bundledSnapshotPath.length === 0) {
      throw new TypeError('bundledSnapshotPath must be a non-empty string');
    }
    const baseDirectory = path.resolve(options.baseDirectory);
    const snapshotsDirectory = path.join(baseDirectory, 'snapshots');
    this.paths = Object.freeze({
      baseDirectory,
      snapshotsDirectory,
      current: path.join(snapshotsDirectory, 'current.json'),
      previous: path.join(snapshotsDirectory, 'previous.json'),
      diagnostics: path.join(baseDirectory, 'diagnostics.jsonl'),
      bundled: path.resolve(options.bundledSnapshotPath),
    });
    this.now = options.now ?? (() => new Date());
    this.afterStep = options.afterStep;
  }

  async loadCurrent(): Promise<SnapshotV2> {
    await this.ensureDirectories();
    try {
      return await this.readAccepted(this.paths.current);
    } catch (error) {
      if (!isMissing(error)) {
        await this.quarantine(this.paths.current, 'current');
        await this.recordDiagnostic('corrupt-current');
      }
    }

    try {
      return await this.readAccepted(this.paths.previous);
    } catch (error) {
      if (!isMissing(error)) {
        await this.quarantine(this.paths.previous, 'previous');
        await this.recordDiagnostic('corrupt-previous');
      }
    }
    return this.readAccepted(this.paths.bundled);
  }

  promote(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotV2> {
    return this.transaction(snapshot, signal);
  }

  async restorePrevious(signal?: AbortSignal): Promise<SnapshotV2> {
    const previous = await this.readAccepted(this.paths.previous);
    return this.transaction(previous, signal);
  }

  async resetBundled(signal?: AbortSignal): Promise<SnapshotV2> {
    const bundled = await this.readAccepted(this.paths.bundled);
    return this.transaction(bundled, signal);
  }

  private async transaction(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotV2> {
    if (this.transactionActive) throw new Error('snapshot transaction is already active');
    this.transactionActive = true;
    try {
      return await this.performTransaction(snapshot, signal);
    } finally {
      this.transactionActive = false;
    }
  }

  private async performTransaction(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotV2> {
    const accepted = assertSafeSnapshot(snapshot);
    throwIfAborted(signal);
    await this.ensureDirectories();
    const currentBefore = await readOptional(this.paths.current);
    const previousBefore = await readOptional(this.paths.previous);
    const nextPath = uniqueTempPath(this.paths.snapshotsDirectory, 'snapshot-next');
    let nextExists = false;
    let transactionStarted = false;

    try {
      const next = await fs.open(nextPath, 'wx', 0o600);
      nextExists = true;
      transactionStarted = true;
      try {
        await next.writeFile(accepted);
        await this.completeStep('after-write-next', signal);
        await next.sync();
        await this.completeStep('after-sync-next-file', signal);
      } finally {
        await next.close();
      }

      await syncDirectory(this.paths.snapshotsDirectory);
      await this.completeStep('after-sync-next-directory', signal);

      if (currentBefore !== undefined) {
        if (await unlinkOptional(this.paths.previous)) {
          await this.completeStep('after-remove-previous', signal);
        }
        await fs.rename(this.paths.current, this.paths.previous);
        await this.completeStep('after-rename-current-to-previous', signal);
        await syncDirectory(this.paths.snapshotsDirectory);
        await this.completeStep('after-sync-previous-directory', signal);
      }

      await fs.rename(nextPath, this.paths.current);
      nextExists = false;
      await this.completeStep('after-rename-next-to-current', signal);
      await syncDirectory(this.paths.snapshotsDirectory);
      await this.completeStep('after-sync-current-directory', signal);

      const currentBytes = await fs.readFile(this.paths.current);
      const reparsed = parseAcceptedBytes(currentBytes);
      if (!currentBytes.equals(accepted)) throw new Error('promoted snapshot bytes differ from accepted bytes');
      await this.completeStep('after-verify-current', signal);
      return reparsed;
    } catch (error) {
      if (!transactionStarted) throw error;
      if (nextExists) await unlinkOptional(nextPath).catch(() => undefined);
      try {
        await this.restorePriorState(currentBefore, previousBefore, nextPath);
      } catch (rollbackError) {
        const message = error instanceof Error ? error.message : 'snapshot transaction failed';
        throw new AggregateError([error, rollbackError], `${message}; rollback failed`);
      }
      throw error;
    } finally {
      if (nextExists) await unlinkOptional(nextPath).catch(() => undefined);
    }
  }

  private async restorePriorState(
    currentBefore: Buffer | undefined,
    previousBefore: Buffer | undefined,
    nextPath: string,
  ): Promise<void> {
    await unlinkOptional(nextPath);

    // Restore current first. If the transaction rotated it away, previous remains
    // a valid recovery point until this write is durable.
    await this.restorePath(this.paths.current, currentBefore, 'rollback-current');
    await this.restorePath(this.paths.previous, previousBefore, 'rollback-previous');
    await syncDirectory(this.paths.snapshotsDirectory);
  }

  private async restorePath(target: string, bytes: Buffer | undefined, tempName: string): Promise<void> {
    const temporary = uniqueTempPath(this.paths.snapshotsDirectory, tempName);
    if (bytes === undefined) {
      await unlinkOptional(target);
      return;
    }

    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await unlinkOptional(target);
      await fs.rename(temporary, target);
    } finally {
      await unlinkOptional(temporary).catch(() => undefined);
    }
  }

  private async completeStep(step: SnapshotRepositoryStep, signal?: AbortSignal): Promise<void> {
    await this.afterStep?.(step);
    throwIfAborted(signal);
  }

  private async readAccepted(file: string): Promise<SnapshotV2> {
    return parseAcceptedBytes(await fs.readFile(file));
  }

  private async ensureDirectories(): Promise<void> {
    await fs.mkdir(this.paths.snapshotsDirectory, { recursive: true });
  }

  private async quarantine(file: string, label: 'current' | 'previous'): Promise<void> {
    const timestamp = safeTimestamp(this.now());
    for (let index = 0; index < 100; index += 1) {
      const suffix = index === 0 ? '' : `-${index}`;
      const target = path.join(
        this.paths.snapshotsDirectory,
        `corrupt-${label}-${timestamp}${suffix}.json`,
      );
      try {
        await fs.access(target);
      } catch (error) {
        if (!isMissing(error)) throw error;
        await fs.rename(file, target);
        await syncDirectory(this.paths.snapshotsDirectory);
        return;
      }
    }
    throw new Error(`unable to quarantine corrupt ${label} snapshot`);
  }

  private async recordDiagnostic(event: 'corrupt-current' | 'corrupt-previous'): Promise<void> {
    try {
      const line = `${JSON.stringify({ timestamp: this.now().toISOString(), event })}\n`;
      const previous = await readTail(this.paths.diagnostics, DIAGNOSTIC_LIMIT_BYTES);
      const lines = previous.split('\n').flatMap((candidate) => {
        const accepted = acceptedDiagnosticLine(candidate);
        return accepted === undefined ? [] : [accepted];
      });
      lines.push(line.trimEnd());
      let bounded = '';
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const candidate = `${lines[index]}\n${bounded}`;
        if (Buffer.byteLength(candidate, 'utf8') > DIAGNOSTIC_LIMIT_BYTES) break;
        bounded = candidate;
      }
      await fs.writeFile(this.paths.diagnostics, bounded, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Diagnostics are bounded metadata only and cannot break recovery.
    }
  }
}
