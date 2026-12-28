/**
 * A plugin document behind the host's checks: its records, preview and images.
 * Framework-free like `host.ts`: the app passes the doc and the files as callbacks.
 */
import { DOCUMENT_LIMITS as LIMITS, utf8Length } from './plugin-block';
import { HostError } from './errors';
import type { PluginLimiter } from './limiter';
import type { HostMessage } from '../sdk/protocol';
import { record, string, toJson } from './values';

export const RECORD_WINDOW_MS = 250;
/** After a write of more than `LARGE_WRITE` records, the next one waits longer. */
export const LARGE_WRITE = 100;
export const LARGE_WRITE_WINDOW_MS = 2000;
export const PREVIEW_WINDOW_MS = 30_000;
/** The doc's size is measured when it opens and after this many record writes. */
export const MEASURE_EVERY = 5000;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
/** Bytes `sniff` gets. */
const HEAD = 64;

export interface HostFiles {
  /** Hash -> type of the images stored for this document (`pluginFiles`). */
  list(): ReadonlyMap<string, string>;
  read(hash: string): Promise<Uint8Array | null>;
  /** Saves a workspace file, adds it to the list and returns its hash. Throws when the device can't save it. */
  save(bytes: Uint8Array, type: string): Promise<string>;
}

export interface HostDocument {
  /** The valid saved records, key -> JSON text. */
  records(): ReadonlyMap<string, string>;
  /** Bytes of the whole Yjs doc with its history. */
  stateBytes(): number;
  /** One transaction with the plugin origin. */
  write(changes: { set: [string, string][]; delete: string[]; version: string }): void;
  setPreview(preview: { text: string; svg: string }): void;
  grants(): string;
  setGrants(grants: string): void;
  files: HostFiles;
  /** A write was refused for a limit (the history, or the records): the app tells the person. */
  refused?(reason: 'history' | 'full'): void;
}

/** The host's timers, repeated here so this file needs nothing from `host.ts`. */
interface Clock {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface DocumentSessionOptions {
  document: HostDocument;
  version: string;
  readOnly(): boolean;
  checkSvg(svg: string): boolean;
  sniff(head: Uint8Array): string;
  post(message: HostMessage): void;
  limiter: PluginLimiter;
  timers: Clock;
}

/** The bytes of a message field. Anything that would make the clone carry more than them is refused first. */
export function bytesOf(value: unknown, max: number): Uint8Array {
  if (
    !(value instanceof Uint8Array) ||
    !(value.buffer instanceof ArrayBuffer) ||
    value.byteOffset !== 0 ||
    value.buffer.byteLength !== value.byteLength
  ) {
    throw new HostError('BAD_REQUEST', 'Expected a Uint8Array that is its whole buffer.');
  }
  if (value.byteLength > max) throw new HostError('TOO_LARGE', 'The file is too large.');
  return value;
}

function recordKey(value: unknown): string {
  const key = string(value, 'key');
  if (!key) throw new HostError('BAD_REQUEST', 'A key is empty.');
  if (key.length > LIMITS.recordKeyLength) throw new HostError('TOO_LARGE', 'A key is too long.');
  return key;
}

const size = (key: string, json: string): number => utf8Length(key) + utf8Length(json);

export class DocumentSession {
  private readonly options: DocumentSessionOptions;
  /** What the frame knows the doc to hold. */
  private saved = new Map<string, string>();
  private savedBytes = 0;
  /** Writes that wait: `null` deletes. */
  private pending = new Map<string, string | null>();
  private done: ((error?: HostError) => void)[] = [];
  private timer: unknown = null;
  private lastWrite = Number.NEGATIVE_INFINITY;
  private window = RECORD_WINDOW_MS;
  private stateBytes: number | null = null;
  private writes = 0;
  private preview: { text: string; svg: string } | null = null;
  private previewTimer: unknown = null;
  private lastPreview = Number.NEGATIVE_INFINITY;

  constructor(options: DocumentSessionOptions) {
    this.options = options;
  }

  /** The records for `init`. */
  open(): Record<string, unknown> {
    this.load(this.options.document.records());
    return Object.fromEntries([...this.saved].map(([key, json]) => [key, JSON.parse(json)]));
  }

  private load(records: ReadonlyMap<string, string>): void {
    this.saved = new Map(records);
    this.savedBytes = 0;
    for (const [key, json] of this.saved) this.savedBytes += size(key, json);
  }

  private writable(): void {
    if (this.options.readOnly()) throw new HostError('READ_ONLY', 'This page can not be edited.');
  }

  // Records

  /** All or nothing: checked against the saved records plus the writes still waiting. */
  update(params: Record<string, unknown>): Promise<null> {
    this.writable();
    const set = record(params.set ?? {});
    const gone = params.delete ?? [];
    if (!Array.isArray(gone)) throw new HostError('BAD_REQUEST', 'delete must be an array.');
    const keys = Object.keys(set);
    if (keys.length > LIMITS.records || gone.length > LIMITS.records) {
      throw new HostError('TOO_LARGE', 'Too many records at once.');
    }
    if (this.history() >= LIMITS.stateBytes) {
      this.options.document.refused?.('history');
      throw new HostError('TOO_LARGE', 'This page has too much history. Duplicate it.');
    }
    const change = new Map<string, string | null>();
    let bytes = 0;
    for (const raw of keys) {
      const key = recordKey(raw);
      const json = toJson(set[raw], LIMITS.recordBytes);
      bytes += size(key, json);
      // Stops early: no need to walk the rest of a huge update.
      if (bytes > LIMITS.contentBytes) this.full();
      change.set(key, json);
    }
    for (const raw of gone) {
      const key = recordKey(raw);
      if (typeof change.get(key) === 'string') {
        throw new HostError('BAD_REQUEST', 'A key is both set and deleted.');
      }
      change.set(key, null);
    }
    const before = this.totals(this.pending);
    const after = this.totals(new Map([...this.pending, ...change]));
    // A merge of two devices can leave a document over a limit: it may still shrink.
    if (
      (after.count > LIMITS.records && after.count > before.count) ||
      (after.bytes > LIMITS.contentBytes && after.bytes > before.bytes)
    ) {
      this.full();
    }
    for (const [key, json] of change) this.pending.set(key, json);
    return new Promise((resolve, reject) => {
      this.done.push((error) => (error ? reject(error) : resolve(null)));
      if (this.timer !== null) return;
      const wait = this.lastWrite + this.window - this.options.timers.now();
      if (wait <= 0) this.flush();
      else this.timer = this.options.timers.set(() => this.flush(), wait);
    });
  }

  private full(): never {
    this.options.document.refused?.('full');
    throw new HostError('TOO_LARGE', 'The document is full.');
  }

  private totals(changes: ReadonlyMap<string, string | null>): { count: number; bytes: number } {
    let count = this.saved.size;
    let bytes = this.savedBytes;
    for (const [key, json] of changes) {
      const old = this.saved.get(key);
      if (old !== undefined) {
        count--;
        bytes -= size(key, old);
      }
      if (json !== null) {
        count++;
        bytes += size(key, json);
      }
    }
    return { count, bytes };
  }

  private history(): number {
    if (this.stateBytes === null || this.writes >= MEASURE_EVERY) {
      this.stateBytes = this.options.document.stateBytes();
      this.writes = 0;
    }
    return this.stateBytes;
  }

  /** Also for the app when the page is about to be left (the tab closes). */
  flush(): void {
    this.timer = null;
    const pending = this.pending;
    const done = this.done;
    this.pending = new Map();
    this.done = [];
    let error: HostError | undefined;
    // Checked again: the page may have been locked or trashed while the write waited.
    if (pending.size > 0 && this.options.readOnly()) {
      error = new HostError('READ_ONLY', 'This page can not be edited.');
    } else {
      const set: [string, string][] = [];
      const gone: string[] = [];
      // Unchanged records aren't written, so sending everything doesn't grow the doc.
      for (const [key, json] of pending) {
        const old = this.saved.get(key);
        if (json === null) {
          if (old !== undefined) gone.push(key);
        } else if (old !== json) set.push([key, json]);
      }
      const count = set.length + gone.length;
      if (count > 0) {
        const { count: _, bytes } = this.totals(pending);
        // Before the write, so the change it announces is not echoed to the frame.
        for (const [key, json] of set) this.saved.set(key, json);
        for (const key of gone) this.saved.delete(key);
        this.savedBytes = bytes;
        this.lastWrite = this.options.timers.now();
        this.window = count > LARGE_WRITE ? LARGE_WRITE_WINDOW_MS : RECORD_WINDOW_MS;
        this.writes += count;
        try {
          this.options.document.write({ set, delete: gone, version: this.options.version });
        } catch {
          this.load(this.options.document.records());
          error = new HostError('NOT_SAVED', 'The records could not be saved.');
        }
      }
    }
    for (const callback of done) callback(error);
  }

  /** The doc changed: tells the frame what others changed. Call it as soon as the doc changes. */
  changed(): void {
    const next = this.options.document.records();
    const set: [string, unknown][] = [];
    const gone: string[] = [];
    // A key with a waiting write is left out: that write is the last one.
    for (const [key, json] of next) {
      if (this.saved.get(key) !== json && !this.pending.has(key)) {
        set.push([key, JSON.parse(json)]);
      }
    }
    for (const key of this.saved.keys()) {
      if (!next.has(key) && !this.pending.has(key)) gone.push(key);
    }
    this.load(next);
    if (set.length === 0 && gone.length === 0) return;
    const payload = { set: Object.fromEntries(set), delete: gone };
    this.options.post({ type: 'event', event: 'document.changed', payload });
  }

  // Preview

  setPreview(params: Record<string, unknown>): null {
    this.writable();
    const text = string(params.text, 'text').replace(/\r\n?/g, '\n');
    if (text.length > LIMITS.previewTextLength) {
      throw new HostError('TOO_LARGE', 'The preview text is too long.');
    }
    const svg = params.svg === undefined ? '' : string(params.svg, 'svg');
    if (utf8Length(svg) > LIMITS.previewSvgBytes) {
      throw new HostError('TOO_LARGE', 'The preview image is over 100 KB.');
    }
    if (svg && !this.options.checkSvg(svg)) {
      throw new HostError('BAD_REQUEST', 'The preview image was refused.');
    }
    this.preview = { text, svg };
    if (this.previewTimer === null) {
      const wait = this.lastPreview + PREVIEW_WINDOW_MS - this.options.timers.now();
      if (wait <= 0) this.savePreview();
      else this.previewTimer = this.options.timers.set(() => this.savePreview(), wait);
    }
    return null;
  }

  private savePreview(): void {
    this.previewTimer = null;
    const preview = this.preview;
    this.preview = null;
    if (!preview || this.options.readOnly()) return;
    this.lastPreview = this.options.timers.now();
    try {
      this.options.document.setPreview(preview);
    } catch {
      // The records are what matter; the next preview tries again.
    }
  }

  // Images

  async putFile(params: Record<string, unknown>): Promise<string> {
    this.writable();
    const bytes = bytesOf(params.bytes, LIMITS.fileBytes);
    // The bytes say the type, not the plugin.
    const type = this.options.sniff(bytes.subarray(0, HEAD));
    if (!IMAGE_TYPES.includes(type)) {
      throw new HostError('BAD_REQUEST', 'Only PNG, JPEG, WebP, GIF and AVIF images.');
    }
    const release = this.options.limiter.takeFilePut(this.options.timers.now());
    if (!release) throw new HostError('RATE_LIMITED', 'Too many files at once.');
    try {
      return `blob:${await this.options.document.files.save(bytes, type)}`;
    } catch {
      throw new HostError('NOT_SAVED', 'This device could not save the file.');
    } finally {
      release();
    }
  }

  async getFile(
    params: Record<string, unknown>,
  ): Promise<{ bytes: Uint8Array; type: string } | null> {
    const ref = string(params.ref, 'ref');
    const hash = /^blob:([0-9a-f]{64})$/.exec(ref)?.[1];
    if (!hash) throw new HostError('BAD_REQUEST', 'Not a file reference.');
    // Only the app's own list: the plugin writes the records, so a hash found there proves nothing.
    if (!this.options.document.files.list().has(hash)) {
      throw new HostError('PERMISSION_DENIED', 'This file is not part of this document.');
    }
    const { limiter, document } = this.options;
    const found = await limiter.read(() => document.files.read(hash));
    if (!found) return null;
    const type = this.options.sniff(found.subarray(0, HEAD));
    if (found.byteLength > LIMITS.fileBytes || !IMAGE_TYPES.includes(type)) {
      throw new HostError('BAD_REQUEST', 'This file can not be read.');
    }
    // A copy, so nothing else in the app's buffer goes along.
    return { bytes: new Uint8Array(found), type };
  }

  /** Saves what waits and stops the timers. */
  dispose(): void {
    this.options.timers.clear(this.timer);
    this.options.timers.clear(this.previewTimer);
    this.flush();
    this.savePreview();
  }
}
