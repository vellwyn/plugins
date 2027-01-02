/**
 * What all blocks of one plugin share on this device: the fetch rate and a queue for storage writes. The app keeps
 * one per plugin and hands it to every host, so more blocks don't mean a higher limit.
 */
export class PluginLimiter {
  private fetches: number[] = [];
  private inFlight = 0;
  private puts: number[] = [];
  private putsInFlight = 0;
  private reads = 0;
  private readonly readers: (() => void)[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private creates: number[] = [];
  private lastOpen = Number.NEGATIVE_INFINITY;

  private stores: number[] = [];
  private readonly settingsQueues = new WeakMap<object, unknown>();

  /** Takes a slot to store settings: 60 a minute. Returns how long to wait for one, 0 when taken. */
  takeSettingsStore(now: number): number {
    this.stores = this.stores.filter((at) => now - at < 60_000);
    const [oldest] = this.stores;
    if (this.stores.length >= 60 && oldest !== undefined) return oldest + 60_000 - now;
    this.stores.push(now);
    return 0;
  }

  /** What all frames of the plugin share for one place to store settings. */
  shared<T>(key: object, make: () => T): T {
    let value = this.settingsQueues.get(key) as T | undefined;
    if (value === undefined) {
      value = make();
      this.settingsQueues.set(key, value);
    }
    return value;
  }

  /** Takes a `documents.create` slot: one every 2 seconds, 20 an hour. */
  takeCreate(now: number): boolean {
    this.creates = this.creates.filter((at) => now - at < 3_600_000);
    const last = this.creates.at(-1);
    if (this.creates.length >= 20 || (last !== undefined && now - last < 2000)) return false;
    this.creates.push(now);
    return true;
  }

  /** Takes a `documents.open` slot: one a second. */
  takeOpen(now: number): boolean {
    if (now - this.lastOpen < 1000) return false;
    this.lastOpen = now;
    return true;
  }

  /** Takes a fetch slot (60 a minute, 4 at a time) and returns its release, or `null` when over the limit. */
  takeFetch(now: number): (() => void) | null {
    this.fetches = this.fetches.filter((at) => now - at < 60_000);
    if (this.fetches.length >= 60 || this.inFlight >= 4) return null;
    this.fetches.push(now);
    this.inFlight++;
    let released = false;
    return () => {
      if (!released) this.inFlight--;
      released = true;
    };
  }

  /** Takes a `files.put` slot (60 a minute, 2 at a time) and returns its release, or `null` when over the limit. */
  takeFilePut(now: number): (() => void) | null {
    this.puts = this.puts.filter((at) => now - at < 60_000);
    if (this.puts.length >= 60 || this.putsInFlight >= 2) return null;
    this.puts.push(now);
    this.putsInFlight++;
    let released = false;
    return () => {
      if (!released) this.putsInFlight--;
      released = true;
    };
  }

  /** Runs at most 4 file reads at a time; the others wait, so a page full of images still loads. */
  async read<T>(run: () => Promise<T>): Promise<T> {
    if (this.reads >= 4) await new Promise<void>((resolve) => this.readers.push(resolve));
    else this.reads++;
    try {
      return await run();
    } finally {
      // The slot goes straight to the next in line.
      const next = this.readers.shift();
      if (next) next();
      else this.reads--;
    }
  }

  /** Runs one at a time, so two blocks can't both pass the storage quota check. */
  serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}
