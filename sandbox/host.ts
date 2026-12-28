/**
 * The host side of the bridge, one instance per frame. Framework-free: the app passes
 * callbacks. Plugin code is hostile input, so every permission, limit, rate and state check is here and none of
 * them relies on the SDK.
 */
import {
  PLUGIN_LIMITS,
  type PluginBlockAttrs,
  parseGrants,
  utf8Length,
} from './plugin-block';
import { DocumentSession, type HostDocument } from './document-host';
import { HostError } from './errors';
import { PluginLimiter } from './limiter';
import type { PluginManifest } from './manifest';
import { checkFetchHeaders, checkFetchUrl, FETCH_TIMEOUT_MS, pluginFetch } from './net';
import {
  API_VERSION,
  type AppShortcut,
  type DatabaseResult,
  type DocumentInfo,
  type HostMessage,
  METHODS,
  type Method,
  type Permission,
  type PluginTheme,
  type PluginView,
} from '../sdk/protocol';
import { checkSaveFile } from './save-file';
import { cleanDatabase, record, string, toJson } from './values';

export const WRITE_WINDOW_MS = 250;
export const WATCH_WINDOW_MS = 500;
export const TOAST_WINDOW_MS = 2000;
export const OPEN_URL_WINDOW_MS = 1000;
export const TOAST_MAX = 200;
export const MAX_PENDING = 64;
export const PICKER_CANCELS = 3;
export const STORAGE_KEY_MAX = 200;
export const STORAGE_MAX_BYTES = 1024 * 1024;
export const QUERY_MAX_ROWS = 5000;
export const SAVE_FILE_WINDOW_MS = 2000;
export const DOCUMENT_TITLE_MAX = 200;

/** `ok` means a plain database this person may read. Anything else is refused. */
export type DatabaseState = 'ok' | 'encrypted' | 'trashed' | 'missing';

export interface HostDatabases {
  /** The app's own picker, which lists plain databases only. `null` when the person cancels. */
  pick(signal: AbortSignal): Promise<{ databaseId: string; title: string } | null>;
  state(databaseId: string): Promise<DatabaseState>;
  read(
    databaseId: string,
    query: { viewId?: string; limit: number },
  ): Promise<{ state: DatabaseState } & Partial<DatabaseResult>>;
  subscribe(databaseId: string, onChange: () => void): () => void;
}

/** Device-only values, already keyed to the workspace and the plugin by the app. */
export interface HostStorage {
  get(key: string): Promise<string | undefined>;
  set(key: string, json: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Bytes used by every key and value except `key`. */
  usedBytes(exceptKey: string): Promise<number>;
}

/** This plugin's own documents. The app filters by plugin and type; the host never sees other pages. */
export interface HostDocuments {
  list(): DocumentInfo[];
  /** The person's role lets them make pages. */
  canCreate(): boolean;
  /** The new page's id. */
  create(type: string, title: string): string;
  /** `false` when the id isn't one of this plugin's documents. */
  open(id: string): boolean;
}

export type BlockPatch = Partial<
  Pick<
    PluginBlockAttrs,
    'data' | 'pluginVersion' | 'fallbackText' | 'fallbackSvg' | 'grants' | 'height'
  >
>;

export interface Timers {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface HostOptions {
  manifest: PluginManifest;
  /** Default `'block'`. */
  view?: PluginView;
  /** The block type, or the document type outside a block. */
  blockType: string;
  /** The frame's `contentWindow`. Messages from any other source are ignored. */
  frameWindow: () => unknown;
  post(message: HostMessage): void;
  /** What `init` needs from the app at the moment the frame is ready. */
  init(): { theme: PluginTheme; locale: string; code: string };
  /** A block view only. */
  block?: {
    /** The current, already checked attributes (`readPluginAttrs`). */
    read(): PluginBlockAttrs;
    /** One transaction. `history: false` keeps it out of undo. */
    write(patch: BlockPatch, options: { history: boolean }): void;
  };
  /** A document view, or a menu page with a shared document. */
  document?: HostDocument;
  documents?: HostDocuments;
  readOnly(): boolean;
  /** Pixels the app covers at the bottom of the frame (its pinned tabs). Passed on only with `fullHeight`. */
  bottomInset?(): number;
  /** The frame element is the focused element. */
  focused(): boolean;
  /** The person clicked or pressed a key just now (`navigator.userActivation.isActive`). */
  activated?(): boolean;
  /**
   * Says whether an SVG is safe to save: the app's SVG check. `'file'` is for a file the person saves, which may
   * carry its own fonts and pictures.
   */
  checkSvg(svg: string, mode?: 'file'): boolean;
  /** The type a file's first bytes say it is. Needed for files. */
  sniff?(head: Uint8Array): string;
  /** Offers a download. */
  saveFile?(name: string, bytes: Uint8Array, type: string): void;
  /** The app shortcuts that win over the plugin. */
  shortcuts?(): AppShortcut[];
  shortcut?(name: string): void;
  resize(height: number): void;
  toast(message: string): void;
  openUrl(url: string): void;
  leaveFocus(): void;
  stopped?(): void;
  databases: HostDatabases;
  storage: HostStorage;
  limiter?: PluginLimiter;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timers?: Timers;
}

const defaultTimers: Timers = {
  now: () => Date.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const PERMISSION_OF: Partial<Record<Method, Permission>> = {
  'ui.pickDatabase': 'database:pick',
  'database.query': 'database:pick',
  'database.watch': 'database:pick',
  'database.unwatch': 'database:pick',
  'storage.get': 'storage',
  'storage.set': 'storage',
  'storage.delete': 'storage',
  'net.fetch': 'network',
  'files.put': 'files',
  'files.get': 'files',
  'document.update': 'documents',
  'document.setPreview': 'documents',
  'documents.list': 'documents',
  'documents.create': 'documents',
  'documents.open': 'documents',
};

/** Refused to a version 1 plugin, whatever it declares. */
const VERSION_2 = new Set<Method>([
  'document.update',
  'document.setPreview',
  'files.put',
  'files.get',
  'ui.saveFile',
  'documents.list',
  'documents.create',
  'documents.open',
]);

/** Which views a method belongs to: everything not listed works in all of them. */
const NEEDS_BLOCK = new Set<Method>(['block.setData', 'block.setFallback', 'ui.resize']);
const NEEDS_DOCUMENT = new Set<Method>([
  'document.update',
  'document.setPreview',
  'files.put',
  'files.get',
]);
/** A grant is kept in the block or in the document, so one of them must be there. */
const NEEDS_GRANTS = new Set<Method>([
  'ui.pickDatabase',
  'database.query',
  'database.watch',
  'database.unwatch',
]);

interface Watch {
  stop(): void;
  timer: unknown;
  last: number;
}

export class PluginHost {
  private readonly options: HostOptions;
  private readonly timers: Timers;
  private readonly limiter: PluginLimiter;
  private started = false;
  private disposed = false;
  private pending = 0;
  private readonly abort = new AbortController();
  private readonly watches = new Map<string, Watch>();
  private picking = false;
  private cancels = 0;
  private lastToast = Number.NEGATIVE_INFINITY;
  private lastOpen = Number.NEGATIVE_INFINITY;
  private lastWrite = Number.NEGATIVE_INFINITY;
  private queued: { patch: BlockPatch; done: ((error?: HostError) => void)[] } | null = null;
  private writeTimer: unknown = null;
  private lastData: string | null = null;
  private lastInset = 0;
  private lastSave = Number.NEGATIVE_INFINITY;
  private readonly view: PluginView;
  private readonly session: DocumentSession | null;

  constructor(options: HostOptions) {
    this.options = options;
    this.timers = options.timers ?? defaultTimers;
    this.limiter = options.limiter ?? new PluginLimiter();
    this.view = options.view ?? 'block';
    this.session =
      this.view !== 'block' && options.document && options.manifest.apiVersion >= 2
        ? new DocumentSession({
            document: options.document,
            version: options.manifest.version,
            readOnly: () => options.readOnly(),
            checkSvg: (svg) => options.checkSvg(svg),
            sniff: (head) => options.sniff?.(head) ?? '',
            post: (message) => options.post(message),
            limiter: this.limiter,
            timers: this.timers,
          })
        : null;
  }

  private get block(): NonNullable<HostOptions['block']> {
    if (this.view !== 'block' || !this.options.block) {
      throw new HostError('UNSUPPORTED', 'Only a block can do this.');
    }
    return this.options.block;
  }

  /** Feed every `message` event of the app window here. */
  handle(event: { source: unknown; data: unknown }): void {
    const frame = this.options.frameWindow();
    if (this.disposed || !frame || event.source !== frame) return;
    const message = event.data as {
      type?: unknown;
      id?: unknown;
      method?: unknown;
      params?: unknown;
    };
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') this.ready();
    else if (message.type === 'stopped') this.options.stopped?.();
    else if (message.type === 'shortcut' && this.started) {
      this.shortcut((message as { name?: unknown }).name);
    } else if (message.type === 'request' && this.started && Number.isSafeInteger(message.id)) {
      void this.respond(message.id as number, message.method, message.params);
    }
  }

  private ready(): void {
    // One `init` per host: a frame that reloaded itself gets nothing more.
    if (this.started) return;
    this.started = true;
    const { manifest, blockType } = this.options;
    const { theme, locale, code } = this.options.init();
    const data = this.view === 'block' ? this.block.read().data : '';
    this.lastData = data;
    const records = this.session?.open();
    const shortcuts = this.options.shortcuts?.();
    this.lastInset = this.inset();
    this.options.post({
      type: 'init',
      apiVersion: API_VERSION,
      pluginId: manifest.id,
      view: this.view,
      blockType,
      data: data ? JSON.parse(data) : null,
      ...(records ? { records } : {}),
      ...(shortcuts ? { shortcuts } : {}),
      readOnly: this.options.readOnly(),
      bottomInset: this.lastInset,
      theme,
      locale,
      granted: [...manifest.permissions],
      code,
    });
  }

  private async respond(id: number, method: unknown, params: unknown): Promise<void> {
    let reply: HostMessage;
    if (this.pending >= MAX_PENDING) {
      reply = failure(id, new HostError('RATE_LIMITED', 'Too many requests are waiting.'));
    } else {
      this.pending++;
      try {
        const result = await this.dispatch(method, params);
        reply = { type: 'response', id, ok: true, result };
      } catch (error) {
        reply = failure(
          id,
          error instanceof HostError ? error : new HostError('BAD_REQUEST', 'The request failed.'),
        );
      } finally {
        this.pending--;
      }
    }
    if (!this.disposed) this.options.post(reply);
  }

  private dispatch(method: unknown, params: unknown): unknown {
    if (!METHODS.includes(method as Method)) {
      throw new HostError('UNSUPPORTED', 'Unknown method.');
    }
    const name = method as Method;
    if (VERSION_2.has(name) && this.options.manifest.apiVersion < 2) {
      throw new HostError('UNSUPPORTED', 'This needs apiVersion 2.');
    }
    if (
      (NEEDS_BLOCK.has(name) && this.view !== 'block') ||
      (NEEDS_DOCUMENT.has(name) && !this.session) ||
      (NEEDS_GRANTS.has(name) && this.view !== 'block' && !this.session)
    ) {
      throw new HostError('UNSUPPORTED', 'This does not work here.');
    }
    const permission = PERMISSION_OF[name];
    if (permission && !this.options.manifest.permissions.includes(permission)) {
      throw new HostError('PERMISSION_DENIED', `The plugin does not declare ${permission}.`);
    }
    switch (name) {
      case 'block.setData':
        return this.setData(record(params));
      case 'block.setFallback':
        return this.setFallback(record(params));
      case 'ui.resize':
        return this.resize(record(params));
      case 'ui.toast':
        return this.toast(record(params));
      case 'ui.openUrl':
        return this.openUrl(record(params));
      case 'ui.leaveFocus':
        this.options.leaveFocus();
        return null;
      case 'ui.pickDatabase':
        return this.pickDatabase();
      case 'database.query':
        return this.query(record(params));
      case 'database.watch':
        return this.watch(record(params));
      case 'database.unwatch':
        this.unwatch(string(record(params).databaseId, 'databaseId'));
        return null;
      case 'storage.get':
        return this.storageGet(record(params));
      case 'storage.set':
        return this.storageSet(record(params));
      case 'storage.delete':
        return this.storageDelete(record(params));
      case 'net.fetch':
        return this.netFetch(record(params));
      case 'document.update':
        return this.session?.update(record(params));
      case 'document.setPreview':
        return this.session?.setPreview(record(params));
      case 'files.put':
        return this.session?.putFile(record(params));
      case 'files.get':
        return this.session?.getFile(record(params));
      case 'ui.saveFile':
        return this.saveFile(record(params));
      case 'documents.list':
        return this.documents.list();
      case 'documents.create':
        return this.createDocument(record(params));
      case 'documents.open':
        return this.openDocument(record(params));
    }
  }

  // The plugin's own documents

  private get documents(): HostDocuments {
    if (!this.options.documents) throw new HostError('UNSUPPORTED', 'This does not work here.');
    return this.options.documents;
  }

  /** Focus alone isn't enough: a full page has it nearly all the time. */
  private clicked(): void {
    if (!this.options.focused() || !this.options.activated?.()) {
      throw new HostError('PERMISSION_DENIED', 'Click the plugin first.');
    }
  }

  private createDocument(params: Record<string, unknown>): string {
    const documents = this.documents;
    const type = string(params.type, 'type');
    if (!this.options.manifest.documents?.some((d) => d.type === type)) {
      throw new HostError('BAD_REQUEST', 'The plugin has no document of that type.');
    }
    const title = string(params.title, 'title');
    if (title.length > DOCUMENT_TITLE_MAX) {
      throw new HostError('TOO_LARGE', 'The title is over 200 characters.');
    }
    if (!documents.canCreate()) throw new HostError('READ_ONLY', 'You can not make pages here.');
    this.clicked();
    if (!this.limiter.takeCreate(this.timers.now())) {
      throw new HostError('RATE_LIMITED', 'One new document every 2 seconds, 20 an hour.');
    }
    return documents.create(type, title);
  }

  private openDocument(params: Record<string, unknown>): null {
    const documents = this.documents;
    const id = string(params.id, 'id');
    this.clicked();
    if (!this.limiter.takeOpen(this.timers.now())) {
      throw new HostError('RATE_LIMITED', 'One document a second.');
    }
    if (!documents.open(id))
      throw new HostError('BAD_REQUEST', 'That is not one of your documents.');
    return null;
  }

  // Block writes

  private writable(): void {
    if (this.options.readOnly()) throw new HostError('READ_ONLY', 'This page can not be edited.');
  }

  private fallback(value: unknown): BlockPatch {
    const { text, svg } = record(value);
    const plain = string(text, 'text').replace(/\r\n?/g, '\n');
    if (plain.length > PLUGIN_LIMITS.fallbackTextLength) {
      throw new HostError('TOO_LARGE', 'The fallback text is too long.');
    }
    if (svg === undefined) return { fallbackText: plain, fallbackSvg: '' };
    const image = string(svg, 'svg');
    if (utf8Length(image) > PLUGIN_LIMITS.fallbackSvgBytes) {
      throw new HostError('TOO_LARGE', 'The fallback image is over 32 KB.');
    }
    if (!this.options.checkSvg(image)) {
      throw new HostError('BAD_REQUEST', 'The fallback image was refused.');
    }
    return { fallbackText: plain, fallbackSvg: image };
  }

  private setData(params: Record<string, unknown>): Promise<null> {
    this.writable();
    const data = toJson(params.data, PLUGIN_LIMITS.dataBytes);
    const fallback = params.fallback === undefined ? {} : this.fallback(params.fallback);
    return this.queue({ data, pluginVersion: this.options.manifest.version, ...fallback });
  }

  private setFallback(params: Record<string, unknown>): Promise<null> {
    this.writable();
    return this.queue(this.fallback(params));
  }

  private resize(params: Record<string, unknown>): null {
    const value = params.height;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new HostError('BAD_REQUEST', 'height must be a number.');
    }
    const height = Math.round(
      Math.min(PLUGIN_LIMITS.maxHeight, Math.max(PLUGIN_LIMITS.minHeight, value)),
    );
    this.options.resize(height);
    if (!this.options.readOnly()) void this.queue({ height }).catch(() => {});
    return null;
  }

  /** At most one write per window; later calls merge into the waiting one. */
  private queue(patch: BlockPatch): Promise<null> {
    return new Promise((resolve, reject) => {
      this.queued ??= { patch: {}, done: [] };
      Object.assign(this.queued.patch, patch);
      this.queued.done.push((error) => (error ? reject(error) : resolve(null)));
      if (this.writeTimer !== null) return;
      const wait = this.lastWrite + WRITE_WINDOW_MS - this.timers.now();
      if (wait <= 0) this.flush();
      else this.writeTimer = this.timers.set(() => this.flush(), wait);
    });
  }

  private flush(): void {
    this.writeTimer = null;
    const queued = this.queued;
    this.queued = null;
    if (!queued) return;
    let error: HostError | undefined;
    // Checked again: the page may have been locked while the write waited.
    if (this.options.readOnly()) {
      error = new HostError('READ_ONLY', 'This page can not be edited.');
    } else {
      const current = this.block.read();
      const changed = Object.fromEntries(
        Object.entries(queued.patch).filter(
          ([key, value]) => current[key as keyof BlockPatch] !== value,
        ),
      ) as BlockPatch;
      if (queued.patch.data !== undefined) this.lastData = queued.patch.data;
      if (Object.keys(changed).length > 0) {
        this.lastWrite = this.timers.now();
        try {
          // Only new data is an undo step: not a fallback, not a height.
          this.block.write(changed, { history: changed.data !== undefined });
        } catch {
          error = new HostError('BAD_REQUEST', 'The block could not be saved.');
        }
      }
    }
    for (const done of queued.done) done(error);
  }

  // UI

  private toast(params: Record<string, unknown>): null {
    const message = string(params.message, 'message');
    if (message.length > TOAST_MAX) throw new HostError('TOO_LARGE', 'The message is too long.');
    const now = this.timers.now();
    if (now - this.lastToast < TOAST_WINDOW_MS) {
      throw new HostError('RATE_LIMITED', 'One message every 2 seconds.');
    }
    this.lastToast = now;
    this.options.toast(message);
    return null;
  }

  private openUrl(params: Record<string, unknown>): null {
    const value = string(params.url, 'url');
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new HostError('BAD_REQUEST', 'The address is not a URL.');
    }
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new HostError('PERMISSION_DENIED', 'Only https links can be opened.');
    }
    if (url.href.length > 2048) throw new HostError('TOO_LARGE', 'The address is too long.');
    // The desktop and Android openers need no click, so without these a plugin could send data out on its own.
    if (!this.options.focused()) {
      throw new HostError('PERMISSION_DENIED', 'Click the block first.');
    }
    const now = this.timers.now();
    if (now - this.lastOpen < OPEN_URL_WINDOW_MS) {
      throw new HostError('RATE_LIMITED', 'One link a second.');
    }
    this.lastOpen = now;
    this.options.openUrl(url.href);
    return null;
  }

  private saveFile(params: Record<string, unknown>): null {
    const { saveFile, manifest, blockType } = this.options;
    if (!saveFile) throw new HostError('UNSUPPORTED', 'This does not work here.');
    this.clicked();
    const now = this.timers.now();
    if (now - this.lastSave < SAVE_FILE_WINDOW_MS) {
      throw new HostError('RATE_LIMITED', 'One file every 2 seconds.');
    }
    // After the click and the rate, so a flood never gets as far as reading the file.
    const extension =
      this.view === 'block'
        ? undefined
        : manifest.documents?.find((d) => d.type === blockType)?.extension;
    const file = checkSaveFile(params, {
      extension,
      sniff: (head) => this.options.sniff?.(head) ?? '',
      checkSvg: (svg) => this.options.checkSvg(svg, 'file'),
    });
    this.lastSave = now;
    saveFile(file.name, file.bytes, file.type);
    return null;
  }

  /** A shortcut the frame caught: only a name from the app's list, and only while the frame has focus. */
  private shortcut(name: unknown): void {
    if (!this.options.focused()) return;
    const known = this.options.shortcuts?.().some((s) => s.name === name);
    if (known) this.options.shortcut?.(name as string);
  }

  private async pickDatabase(): Promise<{ databaseId: string; title: string } | null> {
    this.writable();
    if (!this.options.focused()) throw new HostError('PERMISSION_DENIED', 'Click the block first.');
    if (this.picking) throw new HostError('RATE_LIMITED', 'The picker is already open.');
    if (this.cancels >= PICKER_CANCELS) {
      throw new HostError('RATE_LIMITED', 'Click the block again to choose a database.');
    }
    this.picking = true;
    try {
      const picked = await this.options.databases.pick(this.abort.signal);
      if (!picked || this.disposed) {
        this.cancels++;
        return null;
      }
      this.cancels = 0;
      if ((await this.options.databases.state(picked.databaseId)) !== 'ok') {
        throw new HostError('PERMISSION_DENIED', 'This database can not be read.');
      }
      this.writable();
      const grants = parseGrants(this.grants());
      const grant = `db:${picked.databaseId}`;
      if (!grants.includes(grant)) {
        if (grants.length >= PLUGIN_LIMITS.grants) {
          throw new HostError('TOO_LARGE', 'This block already reads 10 databases.');
        }
        const next = JSON.stringify([...grants, grant]);
        if (parseGrants(next).length === 0) {
          throw new HostError('BAD_REQUEST', 'This database can not be read.');
        }
        this.saveGrants(next);
      }
      return { databaseId: picked.databaseId, title: picked.title };
    } finally {
      this.picking = false;
    }
  }

  // Databases

  private grants(): string {
    return this.view === 'block'
      ? this.block.read().grants
      : (this.options.document?.grants() ?? '');
  }

  private saveGrants(grants: string): void {
    if (this.view === 'block') this.block.write({ grants }, { history: false });
    else this.options.document?.setGrants(grants);
  }

  private granted(databaseId: string): boolean {
    return parseGrants(this.grants()).includes(`db:${databaseId}`);
  }

  private grantedId(params: Record<string, unknown>): string {
    const id = string(params.databaseId, 'databaseId');
    if (!this.granted(id)) {
      throw new HostError('PERMISSION_DENIED', 'This database was not picked for this block.');
    }
    return id;
  }

  private async query(params: Record<string, unknown>): Promise<DatabaseResult> {
    const id = this.grantedId(params);
    const { viewId, limit = QUERY_MAX_ROWS } = params;
    if (viewId !== undefined && typeof viewId !== 'string') {
      throw new HostError('BAD_REQUEST', 'viewId must be a string.');
    }
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw new HostError('BAD_REQUEST', 'limit must be a whole number.');
    }
    const max = Math.min(limit, QUERY_MAX_ROWS);
    const result = await this.options.databases.read(id, {
      limit: max,
      ...(viewId === undefined ? {} : { viewId }),
    });
    // Checked after the read too: the grant may be gone by now.
    if (result.state !== 'ok' || !this.granted(id)) {
      throw new HostError('PERMISSION_DENIED', 'This database can not be read.');
    }
    return cleanDatabase({ properties: result.properties ?? [], rows: result.rows ?? [] }, max);
  }

  private async watch(params: Record<string, unknown>): Promise<null> {
    const id = this.grantedId(params);
    if ((await this.options.databases.state(id)) !== 'ok' || !this.granted(id)) {
      throw new HostError('PERMISSION_DENIED', 'This database can not be read.');
    }
    if (this.disposed || this.watches.has(id)) return null;
    const watch: Watch = { stop: () => {}, timer: null, last: Number.NEGATIVE_INFINITY };
    this.watches.set(id, watch);
    watch.stop = this.options.databases.subscribe(id, () => {
      if (watch.timer !== null) return;
      const wait = watch.last + WATCH_WINDOW_MS - this.timers.now();
      if (wait <= 0) void this.changed(id, watch);
      else watch.timer = this.timers.set(() => void this.changed(id, watch), wait);
    });
    return null;
  }

  private async changed(id: string, watch: Watch): Promise<void> {
    watch.timer = null;
    watch.last = this.timers.now();
    if (!(await this.check(id))) return;
    if (this.disposed || this.watches.get(id) !== watch) return;
    this.options.post({ type: 'event', event: 'database.changed', payload: { databaseId: id } });
  }

  /** `false` after stopping the watch of a database the block may no longer read. */
  private async check(id: string): Promise<boolean> {
    const state = await this.options.databases.state(id).catch(() => 'missing' as const);
    if (state === 'ok' && this.granted(id)) return true;
    if (this.disposed || !this.watches.has(id)) return false;
    this.unwatch(id);
    this.options.post({ type: 'event', event: 'database.revoked', payload: { databaseId: id } });
    return false;
  }

  private unwatch(id: string): void {
    const watch = this.watches.get(id);
    if (!watch) return;
    this.watches.delete(id);
    this.timers.clear(watch.timer);
    watch.stop();
  }

  // Storage

  private key(params: Record<string, unknown>): string {
    const key = string(params.key, 'key');
    if (!key) throw new HostError('BAD_REQUEST', 'key is empty.');
    if (key.length > STORAGE_KEY_MAX) throw new HostError('TOO_LARGE', 'The key is too long.');
    return key;
  }

  private async storageGet(params: Record<string, unknown>): Promise<unknown> {
    const json = await this.options.storage.get(this.key(params));
    return json === undefined ? null : JSON.parse(json);
  }

  private storageSet(params: Record<string, unknown>): Promise<null> {
    const key = this.key(params);
    const json = toJson(params.value, STORAGE_MAX_BYTES);
    return this.limiter.serial(async () => {
      const used = await this.options.storage.usedBytes(key);
      if (used + utf8Length(key) + utf8Length(json) > STORAGE_MAX_BYTES) {
        throw new HostError('TOO_LARGE', 'The plugin already stores 1 MB.');
      }
      await this.options.storage.set(key, json);
      return null;
    });
  }

  private storageDelete(params: Record<string, unknown>): Promise<null> {
    const key = this.key(params);
    return this.limiter.serial(async () => {
      await this.options.storage.delete(key);
      return null;
    });
  }

  // Network

  private async netFetch(params: Record<string, unknown>) {
    const url = checkFetchUrl(params.url, this.options.manifest.network);
    const headers = checkFetchHeaders(params.headers);
    const release = this.limiter.takeFetch(this.timers.now());
    if (!release) throw new HostError('RATE_LIMITED', 'Too many requests.');
    const controller = new AbortController();
    const onDispose = () => controller.abort();
    this.abort.signal.addEventListener('abort', onDispose);
    let timedOut = false;
    const timeout = this.timers.set(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_TIMEOUT_MS);
    try {
      return await pluginFetch(
        this.options.fetch ?? ((input, init) => fetch(input, init)),
        url,
        headers,
        controller.signal,
        () => timedOut,
      );
    } finally {
      this.timers.clear(timeout);
      this.abort.signal.removeEventListener('abort', onDispose);
      release();
    }
  }

  // What the app tells the frame

  /** The block's `data` changed (undo, another device). The plugin's own write is not echoed back. */
  dataChanged(): void {
    if (!this.started || this.disposed || this.view !== 'block') return;
    const { data } = this.block.read();
    if (data === this.lastData) return;
    this.lastData = data;
    const payload = { data: data ? (JSON.parse(data) as unknown) : null };
    this.options.post({ type: 'event', event: 'data.changed', payload });
  }

  /** The document's records changed (another person or device). The plugin's own writes are not echoed back. */
  documentChanged(): void {
    if (!this.started || this.disposed) return;
    this.session?.changed();
  }

  shortcutsChanged(): void {
    if (!this.started || this.disposed) return;
    const shortcuts = this.options.shortcuts?.() ?? [];
    this.options.post({ type: 'event', event: 'shortcuts.changed', payload: { shortcuts } });
  }

  themeChanged(theme: PluginTheme): void {
    if (!this.started || this.disposed) return;
    this.options.post({ type: 'event', event: 'theme.changed', payload: { theme } });
  }

  readOnlyChanged(): void {
    if (!this.started || this.disposed) return;
    const payload = { readOnly: this.options.readOnly() };
    this.options.post({ type: 'event', event: 'readOnly.changed', payload });
  }

  /** The pinned tabs came or went. Says nothing when the plugin already has this value. */
  bottomInsetChanged(): void {
    if (!this.started || this.disposed) return;
    const bottomInset = this.inset();
    if (bottomInset === this.lastInset) return;
    this.lastInset = bottomInset;
    this.options.post({ type: 'event', event: 'bottomInset.changed', payload: { bottomInset } });
  }

  private inset(): number {
    if (this.view === 'block' || !this.options.manifest.fullHeight) return 0;
    return this.options.bottomInset?.() ?? 0;
  }

  /** Writes what is waiting now: the tab is being hidden or closed. */
  saveNow(): void {
    if (this.disposed) return;
    this.timers.clear(this.writeTimer);
    this.flush();
    this.session?.flush();
  }

  /** The frame got focus: the picker may be asked for again. */
  frameFocused(): void {
    this.cancels = 0;
  }

  /** Re-checks every watch, after encryption, trash or grant changes. */
  async recheck(): Promise<void> {
    await Promise.all([...this.watches.keys()].map((id) => this.check(id)));
  }

  /** On unmount: saves a waiting write, drops watches, aborts fetches and closes the picker. */
  dispose(): void {
    if (this.disposed) return;
    this.timers.clear(this.writeTimer);
    this.flush();
    this.session?.dispose();
    this.disposed = true;
    this.abort.abort();
    for (const id of [...this.watches.keys()]) this.unwatch(id);
  }
}

function failure(id: number, error: HostError): HostMessage {
  return {
    type: 'response',
    id,
    ok: false,
    error: { code: error.code, message: error.message },
  };
}
