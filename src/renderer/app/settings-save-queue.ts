import type { PersistedSettings } from '../../shared/contracts';

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

interface QueuedWrite {
  readonly settings: PersistedSettings;
  readonly key: string;
  readonly waiters: Waiter[];
}

export interface SettingsSaveQueue {
  markPersisted(settings: PersistedSettings): void;
  enqueue(settings: PersistedSettings): Promise<void>;
}

function settingsKey(settings: PersistedSettings): string {
  return JSON.stringify(settings);
}

class SerializedSettingsSaveQueue implements SettingsSaveQueue {
  private active: QueuedWrite | undefined;
  private pending: QueuedWrite | undefined;
  private persistedKey: string | undefined;

  constructor(private readonly save: (settings: PersistedSettings) => Promise<void>) {}

  markPersisted(settings: PersistedSettings): void {
    if (this.active !== undefined || this.pending !== undefined) {
      throw new Error('cannot mark settings persisted while a save is active');
    }
    this.persistedKey = settingsKey(settings);
  }

  enqueue(settings: PersistedSettings): Promise<void> {
    const key = settingsKey(settings);
    if (this.active === undefined && key === this.persistedKey) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      if (this.active === undefined) {
        this.start({ settings, key, waiters: [waiter] });
        return;
      }
      if (this.pending?.key === key) {
        this.pending.waiters.push(waiter);
        return;
      }
      const waiters = this.pending === undefined
        ? [waiter]
        : [...this.pending.waiters, waiter];
      this.pending = { settings, key, waiters };
    });
  }

  private start(write: QueuedWrite): void {
    this.active = write;
    void this.perform(write);
  }

  private async perform(write: QueuedWrite): Promise<void> {
    try {
      await this.save(write.settings);
      this.persistedKey = write.key;
      for (const waiter of write.waiters) waiter.resolve();
    } catch (error) {
      for (const waiter of write.waiters) waiter.reject(error);
    } finally {
      if (this.active === write) this.active = undefined;
      this.advance();
    }
  }

  private advance(): void {
    const next = this.pending;
    this.pending = undefined;
    if (next === undefined) return;
    if (next.key === this.persistedKey) {
      for (const waiter of next.waiters) waiter.resolve();
      return;
    }
    this.start(next);
  }
}

export function createSettingsSaveQueue(
  save: (settings: PersistedSettings) => Promise<void>,
): SettingsSaveQueue {
  if (typeof save !== 'function') throw new TypeError('settings save must be a function');
  return new SerializedSettingsSaveQueue(save);
}
