/**
 * What all blocks of one plugin share on this device: the fetch rate and a queue for storage writes. The app keeps
 * one per plugin and hands it to every host, so more blocks don't mean a higher limit.
 */
export class PluginLimiter {
  private fetches: number[] = [];
  private inFlight = 0;
  private queue: Promise<unknown> = Promise.resolve();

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

  /** Runs one at a time, so two blocks can't both pass the storage quota check. */
  serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}
