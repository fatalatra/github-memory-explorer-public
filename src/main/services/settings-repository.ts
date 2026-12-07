import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PersistedSettings } from '../../shared/contracts';

const PIN_ID = /^(?:owner|domain|repository|module|artifact|file|commit|issue|pullRequest|activityBucket):[a-f0-9]{20}$/u;
const MAX_PINS = 1_000;
const MIN_PANEL_WIDTH = 160;
const MAX_PANEL_WIDTH = 800;
const DIRECTORY_SYNC_UNSUPPORTED = new Set([
  'EACCES', 'EBADF', 'EINVAL', 'EISDIR', 'ENOTSUP', 'EPERM', 'UNKNOWN',
]);

export const DEFAULT_SETTINGS: PersistedSettings = Object.freeze({
  savedPinIds: Object.freeze([]) as unknown as string[],
  inspectorMode: 'follow',
  panelWidths: Object.freeze({ left: 248, right: 320 }),
  collapsedPanels: Object.freeze({ left: false, right: false }),
  density: 'comfortable',
  effectsQuality: 'auto',
  reducedMotion: false,
  expertCommands: false,
  lastMode: 'galaxy',
});

export interface SettingsRepositoryOptions {
  readonly baseDirectory: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function pins(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_PINS || value.some((item) => (
    typeof item !== 'string' || !PIN_ID.test(item)
  ))) return [...DEFAULT_SETTINGS.savedPinIds];
  return [...new Set(value)];
}

function panelWidths(value: unknown): PersistedSettings['panelWidths'] {
  if (!isRecord(value) || !hasExactKeys(value, ['left', 'right'])) {
    return { ...DEFAULT_SETTINGS.panelWidths };
  }
  if (![value.left, value.right].every((width) => (
    Number.isSafeInteger(width)
    && (width as number) >= MIN_PANEL_WIDTH
    && (width as number) <= MAX_PANEL_WIDTH
  ))) return { ...DEFAULT_SETTINGS.panelWidths };
  return { left: value.left as number, right: value.right as number };
}

function collapsedPanels(value: unknown): PersistedSettings['collapsedPanels'] {
  if (!isRecord(value)
    || !hasExactKeys(value, ['left', 'right'])
    || typeof value.left !== 'boolean'
    || typeof value.right !== 'boolean') {
    return { ...DEFAULT_SETTINGS.collapsedPanels };
  }
  return { left: value.left, right: value.right };
}

function sanitizeSettings(value: unknown): PersistedSettings {
  const record = isRecord(value) ? value : {};
  return {
    savedPinIds: pins(Object.hasOwn(record, 'savedPinIds') ? record.savedPinIds : undefined),
    inspectorMode: record.inspectorMode === 'pinned' || record.inspectorMode === 'follow'
      ? record.inspectorMode
      : DEFAULT_SETTINGS.inspectorMode,
    panelWidths: panelWidths(record.panelWidths),
    collapsedPanels: collapsedPanels(record.collapsedPanels),
    density: record.density === 'compact' || record.density === 'comfortable'
      ? record.density
      : DEFAULT_SETTINGS.density,
    effectsQuality: record.effectsQuality === 'auto' || record.effectsQuality === 'ultra'
      ? record.effectsQuality
      : DEFAULT_SETTINGS.effectsQuality,
    reducedMotion: typeof record.reducedMotion === 'boolean'
      ? record.reducedMotion
      : DEFAULT_SETTINGS.reducedMotion,
    expertCommands: typeof record.expertCommands === 'boolean'
      ? record.expertCommands
      : DEFAULT_SETTINGS.expertCommands,
    lastMode: record.lastMode === 'galaxy'
      || record.lastMode === 'blueprint'
      ? record.lastMode
      : DEFAULT_SETTINGS.lastMode,
  };
}

function canonicalBytes(value: PersistedSettings): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function unlinkOptional(file: string): Promise<void> {
  try {
    await fs.unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(directory, 'r');
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!DIRECTORY_SYNC_UNSUPPORTED.has(code ?? '')) throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export class SettingsRepository {
  readonly path: string;

  private readonly baseDirectory: string;
  private writerActive = false;

  constructor(options: SettingsRepositoryOptions) {
    if (typeof options.baseDirectory !== 'string' || options.baseDirectory.length === 0) {
      throw new TypeError('baseDirectory must be a non-empty string');
    }
    this.baseDirectory = path.resolve(options.baseDirectory);
    this.path = path.join(this.baseDirectory, 'settings.json');
  }

  async load(): Promise<PersistedSettings> {
    try {
      const bytes = await fs.readFile(this.path, 'utf8');
      return sanitizeSettings(JSON.parse(bytes) as unknown);
    } catch {
      return sanitizeSettings(undefined);
    }
  }

  async save(value: PersistedSettings): Promise<void> {
    if (this.writerActive) throw new Error('settings writer is already active');
    this.writerActive = true;
    try {
      await this.write(value);
    } finally {
      this.writerActive = false;
    }
  }

  private async write(value: PersistedSettings): Promise<void> {
    const sanitized = sanitizeSettings(value);
    const bytes = canonicalBytes(sanitized);
    await fs.mkdir(this.baseDirectory, { recursive: true });
    const nextPath = path.join(
      this.baseDirectory,
      `settings-next-${process.pid}-${randomUUID()}.tmp`,
    );
    const handle = await fs.open(nextPath, 'wx', 0o600);
    let nextExists = true;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      await syncDirectory(this.baseDirectory);
      await fs.rename(nextPath, this.path);
      nextExists = false;
      await syncDirectory(this.baseDirectory);
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    } finally {
      if (nextExists) await unlinkOptional(nextPath).catch(() => undefined);
    }
  }
}
