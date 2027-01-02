/** Merges a plugin's settings writes before they are stored. */
import { HostError } from './errors';
import type { Timers } from './host';
import type { PluginLimiter } from './limiter';
import type { SettingsScope } from '../sdk/protocol';
import { settingsFit } from './settings';

/** Where one plugin's settings are kept, as the app sees it. One object per plugin and workspace. */
export interface HostSettings {
  /** `{}` when the person may not see them. */
  get(scope: SettingsScope): Promise<ReadonlyMap<string, unknown>>;
  /** The person's role allows writing. */
  mayWrite(scope: SettingsScope): boolean;
  /** A write could be stored now: false offline or paused. */
  ready(scope: SettingsScope): boolean;
  /** Stores one merged batch; `null` deletes. A `HostError` reaches the plugin with its code. */
  store(scope: SettingsScope, changes: ReadonlyMap<string, unknown>): Promise<void>;
  /** Values may have changed. Returns the unsubscribe function. */
  watch(listener: (scope: SettingsScope) => void): () => void;
}

export const SETTINGS_WINDOW_MS: Record<SettingsScope, number> = {
  personal: 250,
  workspace: 1000,
};

interface Write {
  key: string;
  value: unknown;
  done(error?: unknown): void;
}

interface Lane {
  waiting: Write[];
  /** Taken from `waiting`, not answered yet. */
  sending: Write[];
  timer: unknown;
  last: number;
  stored: Promise<void>;
}

const lane = (): Lane => ({
  waiting: [],
  sending: [],
  timer: null,
  last: Number.NEGATIVE_INFINITY,
  stored: Promise.resolve(),
});

export class SettingsQueue {
  private readonly lanes: Record<SettingsScope, Lane> = { personal: lane(), workspace: lane() };

  private readonly settings: HostSettings;
  private readonly timers: Timers;
  private readonly limiter: PluginLimiter;
  private readonly refused = new Set<(scope: SettingsScope) => void>();

  constructor(settings: HostSettings, timers: Timers, limiter: PluginLimiter) {
    this.settings = settings;
    this.timers = timers;
    this.limiter = limiter;
  }

  /** Resolves once the value is stored. */
  set(scope: SettingsScope, key: string, value: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const at = this.lanes[scope];
      at.waiting.push({ key, value, done: (error) => (error ? reject(error) : resolve()) });
      if (at.timer === null) {
        this.schedule(scope, Math.max(0, at.last + SETTINGS_WINDOW_MS[scope] - this.timers.now()));
      }
    });
  }

  /**
   * What the plugin already said and the store doesn't have yet. Without it, an answer that arrives while the person
   * types on would put the older value back in the plugin.
   */
  pending(scope: SettingsScope): ReadonlyMap<string, unknown> {
    const { sending, waiting } = this.lanes[scope];
    return new Map([...sending, ...waiting].map(({ key, value }) => [key, value]));
  }

  /** Runs when a write failed: a frame that was shown it has to see the stored value again. */
  onRefused(listener: (scope: SettingsScope) => void): () => void {
    this.refused.add(listener);
    return () => this.refused.delete(listener);
  }

  /** Stores what waits now: the frame closes or the app is left. */
  flush(): void {
    for (const scope of ['personal', 'workspace'] as const) this.store(scope, true);
  }

  private schedule(scope: SettingsScope, ms: number): void {
    this.lanes[scope].timer = this.timers.set(() => this.store(scope, false), ms);
  }

  private store(scope: SettingsScope, now: boolean): void {
    const at = this.lanes[scope];
    this.timers.clear(at.timer);
    at.timer = null;
    if (at.waiting.length === 0) return;
    const wait = this.limiter.takeSettingsStore(this.timers.now());
    // Over the rate the writes keep merging, except on the way out.
    if (wait > 0 && !now) {
      this.schedule(scope, wait);
      return;
    }
    const writes = at.waiting;
    at.waiting = [];
    at.sending.push(...writes);
    at.last = this.timers.now();
    // One after another, so an older batch never lands on a newer one.
    at.stored = at.stored.then(() => this.send(scope, writes));
  }

  private async send(scope: SettingsScope, writes: Write[]): Promise<void> {
    const accepted: Write[] = [];
    let failed = false;
    try {
      const values = new Map(await this.settings.get(scope));
      const changes = new Map<string, unknown>();
      for (const write of writes) {
        const after = new Map(values);
        if (write.value === null) after.delete(write.key);
        else after.set(write.key, write.value);
        if (!settingsFit(values, after)) {
          failed = true;
          write.done(new HostError('TOO_LARGE', 'The settings are too large.'));
          continue;
        }
        if (write.value === null) values.delete(write.key);
        else values.set(write.key, write.value);
        changes.set(write.key, write.value);
        accepted.push(write);
      }
      if (changes.size > 0) await this.settings.store(scope, changes);
      for (const write of accepted) write.done();
    } catch (error) {
      failed = true;
      // A write already answered above ignores the second answer.
      for (const write of writes) write.done(error);
    }
    const at = this.lanes[scope];
    at.sending = at.sending.filter((write) => !writes.includes(write));
    if (failed) for (const listener of [...this.refused]) listener(scope);
  }
}
