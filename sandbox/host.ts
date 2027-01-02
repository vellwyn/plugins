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
import {
  checkFetchBody,
  checkFetchHeaders,
  checkFetchMethod,
  checkFetchUrl,
  FETCH_TIMEOUT_MS,
  pluginFetch,
  type SecretHeader,
} from './net';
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
  type SettingsScope,
} from '../sdk/protocol';
import { checkSaveFile } from './save-file';
import { isStorableValue, SETTINGS_KEY, SETTINGS_LIMITS } from './settings';
import { type HostSettings, SettingsQueue } from './settings-queue';
import { cleanDatabase, record, string, toJson } from './values';

export const WRITE_WINDOW_MS = 250;
/** A canvas component nobody is using here: every open device runs it, so its writes are merged harder. */
export const IDLE_WRITE_WINDOW_MS = 5000;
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

export type SecretStatus = 'set' | 'not-set' | 'unavailable';

/** The keys a person gave the app (the app keeps them). The host asks about them and never holds one. */
export interface HostSecrets {
  status(id: string): Promise<SecretStatus>;
  /** Shows the app's dialog. */
  request(id: string, signal: AbortSignal): Promise<'saved' | 'cancelled'>;
  /** The header for a request to `url`, or `SECRET_NEEDED`. Called by `net.ts` only. */
  apply(id: string, url: URL): Promise<SecretHeader>;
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
  /** A block or canvas view only. */
  block?: {
    /** The current, already checked attributes (`readPluginAttrs`). Empty ones for a deleted element. */
    read(): PluginBlockAttrs;
    /**
     * One transaction. `history: false` keeps it out of undo. Does nothing when the element is gone. A `HostError`
     * (say `TOO_LARGE`) reaches the plugin with its code. A canvas view gets data and the rest in separate calls.
     */
    write(patch: BlockPatch, options: { history: boolean }): void;
    /** A canvas view: ends the undo step that writes are merging into. */
    stopCapturing?(): void;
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
  /** Without it (a public page) `settings.*` is `UNSUPPORTED`. */
  settings?: HostSettings;
  /** Without it (keys don't work here) `secrets.status` is `unavailable` and `secrets.request` `UNSUPPORTED`. */
  secrets?: HostSecrets;
  /** The person clicked the cover (§4.5). A canvas component is used while one uses it. */
  used?(): boolean;
  /** The person switched off "Can send and change data" for this plugin. */
  writesOff?(): boolean;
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
  'secrets.status': 'secrets',
  'secrets.request': 'secrets',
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

/** Refused below version 4. */
const VERSION_4 = new Set<Method>([
  'settings.get',
  'settings.set',
  'settings.canSet',
  'secrets.status',
  'secrets.request',
]);

const SCOPES = ['personal', 'workspace'] as const;

function settingsScope(params: unknown): SettingsScope {
  const { scope } = record(params);
  if (scope !== 'personal' && scope !== 'workspace') {
    throw new HostError('BAD_REQUEST', "The scope must be 'personal' or 'workspace'.");
  }
  return scope;
}

/** The same text for equal values, whatever order a server gives the keys in. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/** What may go to a frame: a server or another device can have written anything. */
function cleanSettings(values: ReadonlyMap<string, unknown>): Map<string, unknown> {
  return new Map(
    [...values].filter(([key, value]) => SETTINGS_KEY.test(key) && isStorableValue(value)),
  );
}

/** A canvas component has no documents of its own, whatever its plugin declares. */
const NOT_ON_CANVAS = new Set<Method>(['documents.list', 'documents.create', 'documents.open']);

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
  /** The data being written right now: `dataChanged` may be called from inside the write. */
  private writing: string | null = null;
  /** Canvas only, set by the app alone: nothing a plugin says changes it. */
  private inUse = false;
  private lastInset = 0;
  private lastSave = Number.NEGATIVE_INFINITY;
  private readonly view: PluginView;
  private readonly session: DocumentSession | null;
  private readonly settingsQueue: SettingsQueue | null;
  /** The values the frame last saw or wrote, so `onChange` stays quiet when nothing differs. */
  private readonly seen: Partial<Record<SettingsScope, Map<string, unknown>>> = {};
  private unwatchSettings: (() => void) | null = null;

  constructor(options: HostOptions) {
    this.options = options;
    this.timers = options.timers ?? defaultTimers;
    this.limiter = options.limiter ?? new PluginLimiter();
    this.view = options.view ?? 'block';
    const { settings } = options;
    this.settingsQueue = settings
      ? this.limiter.shared(settings, () => new SettingsQueue(settings, this.timers, this.limiter))
      : null;
    this.session =
      !this.inElement && options.document && options.manifest.apiVersion >= 2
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

  /** The frame belongs to one element that holds its data: a block in a page or a component on a canvas. */
  private get inElement(): boolean {
    return this.view === 'block' || this.view === 'canvas';
  }

  private get block(): NonNullable<HostOptions['block']> {
    if (!this.inElement || !this.options.block) {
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
    const data = this.inElement ? this.block.read().data : '';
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
      data: parseData(data),
      ...(records ? { records } : {}),
      ...(shortcuts ? { shortcuts } : {}),
      readOnly: this.options.readOnly(),
      bottomInset: this.lastInset,
      theme,
      locale,
      granted: [...manifest.permissions],
      code,
    });
    this.watchSettings();
  }

  // Settings (§4.2)

  private declares(scope: SettingsScope): boolean {
    const { manifest } = this.options;
    return manifest.apiVersion >= 4 && manifest.permissions.includes(`settings:${scope}`);
  }

  private watchSettings(): void {
    const { settings } = this.options;
    const scopes = SCOPES.filter((scope) => this.declares(scope));
    if (!settings || scopes.length === 0) return;
    for (const scope of scopes) {
      void this.loadSettings(scope).then(
        (values) => {
          this.seen[scope] ??= values;
        },
        () => {},
      );
    }
    const changed = (scope: SettingsScope) => void this.settingsChanged(scope);
    const stops = [settings.watch(changed), this.settingsQueue?.onRefused(changed)];
    this.unwatchSettings = () => {
      for (const stop of stops) stop?.();
    };
  }

  private async loadSettings(scope: SettingsScope): Promise<Map<string, unknown>> {
    if (!this.options.settings) throw new HostError('UNSUPPORTED', 'This does not work here.');
    return cleanSettings(await this.options.settings.get(scope));
  }

  private async settingsChanged(scope: SettingsScope): Promise<void> {
    if (!this.declares(scope)) return;
    const values = await this.loadSettings(scope).catch(() => null);
    if (!values || this.disposed) return;
    for (const [key, value] of this.settingsQueue?.pending(scope) ?? []) {
      if (value === null) values.delete(key);
      else values.set(key, value);
    }
    const next = Object.fromEntries(values);
    const seen = this.seen[scope];
    if (seen && canonical(Object.fromEntries(seen)) === canonical(next)) return;
    this.seen[scope] = values;
    this.options.post({
      type: 'event',
      event: 'settings.changed',
      payload: { scope, values: next },
    });
  }

  private async getSettings(scope: SettingsScope): Promise<Record<string, unknown>> {
    const values = await this.loadSettings(scope);
    this.seen[scope] = values;
    return Object.fromEntries(values);
  }

  private canSetSettings(scope: SettingsScope): boolean {
    const { settings } = this.options;
    return Boolean(
      settings && this.declares(scope) && settings.mayWrite(scope) && settings.ready(scope),
    );
  }

  private setSettings(scope: SettingsScope, params: Record<string, unknown>): Promise<null> {
    const { settings } = this.options;
    const queue = this.settingsQueue;
    if (!settings || !queue) throw new HostError('UNSUPPORTED', 'This does not work here.');
    const key = string(params.key, 'key');
    if (!SETTINGS_KEY.test(key)) {
      throw new HostError('BAD_REQUEST', 'A key is 1 to 64 letters, digits, dots, - or _.');
    }
    const value: unknown =
      params.value === null ? null : JSON.parse(toJson(params.value, SETTINGS_LIMITS.bytes));
    if (!isStorableValue(value)) throw new HostError('BAD_REQUEST', 'The value must be JSON.');
    if (!settings.mayWrite(scope)) {
      throw new HostError('READ_ONLY', 'These settings can not be changed here.');
    }
    if (scope === 'workspace' && !this.wasUsed()) {
      throw new HostError('NEEDS_USE', 'The person has to click the plugin first.');
    }
    // Before the store, so a notice about this write finds nothing new.
    const seen = this.seen[scope];
    if (value === null) seen?.delete(key);
    else seen?.set(key, value);
    return queue.set(scope, key, value).then(() => null);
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
      (NOT_ON_CANVAS.has(name) && this.view === 'canvas') ||
      (NEEDS_BLOCK.has(name) && !this.inElement) ||
      (NEEDS_DOCUMENT.has(name) && !this.session) ||
      (NEEDS_GRANTS.has(name) && !this.inElement && !this.session)
    ) {
      throw new HostError('UNSUPPORTED', 'This does not work here.');
    }
    if (VERSION_4.has(name) && this.options.manifest.apiVersion < 4) {
      throw new HostError('UNSUPPORTED', 'This needs apiVersion 4.');
    }
    const scope = name.startsWith('settings.') ? settingsScope(params) : null;
    // `canSet` answers `false` without the permission instead of failing.
    const permission =
      scope && name !== 'settings.canSet' ? (`settings:${scope}` as const) : PERMISSION_OF[name];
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
        // A component that isn't in use must not end the person's typing elsewhere on the board.
        if (this.view !== 'canvas' || this.inUse) this.options.leaveFocus();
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
      case 'secrets.status':
        return this.secretStatus(record(params));
      case 'secrets.request':
        return this.requestSecret(record(params));
      case 'settings.get':
        return this.getSettings(scope as SettingsScope);
      case 'settings.set':
        return this.setSettings(scope as SettingsScope, record(params));
      case 'settings.canSet':
        return this.canSetSettings(scope as SettingsScope);
    }
  }

  // The plugin's own documents

  private get documents(): HostDocuments {
    if (!this.options.documents) throw new HostError('UNSUPPORTED', 'This does not work here.');
    return this.options.documents;
  }

  /** The person clicked into the plugin (§4.5). Focus doesn't count: a frame can take it by itself. */
  private wasUsed(): boolean {
    return this.view === 'canvas' ? this.inUse : this.options.used?.() === true;
  }

  /** Throws when a request that writes may not go out now. */
  private checkWrite(): void {
    if (this.options.readOnly()) throw new HostError('READ_ONLY', 'This page can not be edited.');
    if (!this.wasUsed()) {
      throw new HostError('NEEDS_USE', 'The person has to click the plugin first.');
    }
    if (this.options.writesOff?.()) {
      throw new HostError('WRITES_OFF', 'Sending and changing data is switched off.');
    }
  }

  /** A canvas component gets the things that need a person only while one uses it. */
  private idle(): boolean {
    return this.view === 'canvas' && !this.inUse;
  }

  /** Focus alone isn't enough: a full page has it nearly all the time. */
  private clicked(): void {
    if (this.idle() || !this.options.focused() || !this.options.activated?.()) {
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
    // The person sets a component's size; the makers' `mount` helper still calls this on every redraw.
    if (this.view === 'canvas') return null;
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
      const gap = this.idle() ? IDLE_WRITE_WINDOW_MS : WRITE_WINDOW_MS;
      const wait = this.lastWrite + gap - this.timers.now();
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
      try {
        this.write(queued.patch);
      } catch (thrown) {
        error =
          thrown instanceof HostError
            ? thrown
            : new HostError('BAD_REQUEST', 'The block could not be saved.');
      }
    }
    for (const done of queued.done) done(error);
  }

  /** Writes what differs from the element. A component's data goes apart: only it can be an undo step. */
  private write(patch: BlockPatch): void {
    const current = this.block.read();
    const changed = Object.fromEntries(
      Object.entries(patch).filter(([key, value]) => current[key as keyof BlockPatch] !== value),
    ) as BlockPatch;
    const { data, ...rest } = changed;
    const parts: BlockPatch[] =
      this.view === 'canvas' ? [...(data === undefined ? [] : [{ data }]), rest] : [changed];
    for (const part of parts) {
      if (Object.keys(part).length === 0) continue;
      this.lastWrite = this.timers.now();
      this.writing = part.data ?? null;
      try {
        // Only new data is an undo step: not a fallback, not a height, nothing while nobody uses a component.
        this.block.write(part, { history: part.data !== undefined && !this.idle() });
      } finally {
        this.writing = null;
      }
      if (part.data !== undefined) this.lastData = part.data;
    }
    // Unchanged data is already in the element.
    if (patch.data !== undefined && data === undefined) this.lastData = patch.data;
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
    if (this.idle() || !this.options.focused()) {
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
    const extension = this.inElement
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
    if (this.idle() || !this.options.focused()) {
      throw new HostError('PERMISSION_DENIED', 'Click the block first.');
    }
    this.takeDialog();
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

  /** One of the app's dialogs at a time, and none after three cancels until the frame is focused again. */
  private takeDialog(): void {
    if (this.picking) throw new HostError('RATE_LIMITED', 'A dialog is already open.');
    if (this.cancels >= PICKER_CANCELS) {
      throw new HostError('RATE_LIMITED', 'Click the plugin again first.');
    }
    this.picking = true;
  }

  // Keys

  private declaredSecret(value: unknown) {
    const id = string(value, 'id');
    const declared = this.options.manifest.secrets?.find((s) => s.id === id);
    if (!declared) throw new HostError('BAD_REQUEST', 'The plugin has no key of that name.');
    return declared;
  }

  private async secretStatus(params: Record<string, unknown>) {
    const { id } = this.declaredSecret(params.id);
    return this.options.secrets ? this.options.secrets.status(id) : 'unavailable';
  }

  private async requestSecret(params: Record<string, unknown>) {
    const { id } = this.declaredSecret(params.id);
    const { secrets } = this.options;
    if (!secrets) throw new HostError('UNSUPPORTED', 'Keys do not work here.');
    this.clicked();
    this.takeDialog();
    try {
      const answer = await secrets.request(id, this.abort.signal);
      if (answer !== 'saved' || this.disposed) {
        this.cancels++;
        return 'cancelled';
      }
      this.cancels = 0;
      return answer;
    } finally {
      this.picking = false;
    }
  }

  /** What `net.ts` calls for the header of a request with `secret`. */
  private secretFor(value: unknown, url: URL): (() => Promise<SecretHeader>) | undefined {
    if (value === undefined) return;
    const { id, host } = this.declaredSecret(value);
    if (url.hostname !== host) {
      throw new HostError('PERMISSION_DENIED', 'This key is for another host.');
    }
    const { secrets } = this.options;
    if (!secrets) throw new HostError('SECRET_NEEDED', 'There is no key here.');
    return () => secrets.apply(id, url);
  }

  // Databases

  private grants(): string {
    return this.inElement ? this.block.read().grants : (this.options.document?.grants() ?? '');
  }

  private saveGrants(grants: string): void {
    if (this.inElement) this.block.write({ grants }, { history: false });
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

  /**
   * What the call asks for decides what it needs, so it is all checked here. Each field is read once, and everything
   * up to the first wait runs at once, on the values that were checked.
   */
  private async netFetch(params: Record<string, unknown>) {
    const { url: to, method: asked, headers: given, body: sent, secret: keyId } = params;
    const { manifest } = this.options;
    const v4 = manifest.apiVersion >= 4;
    if (!v4 && (asked !== undefined || sent !== undefined || keyId !== undefined)) {
      throw new HostError('UNSUPPORTED', 'This needs apiVersion 4.');
    }
    const method = checkFetchMethod(asked);
    if (method !== 'GET' && !manifest.permissions.includes('network:write')) {
      throw new HostError('PERMISSION_DENIED', 'The plugin does not declare network:write.');
    }
    if (keyId !== undefined && !manifest.permissions.includes('secrets')) {
      throw new HostError('PERMISSION_DENIED', 'The plugin does not declare secrets.');
    }
    const url = checkFetchUrl(to, manifest.network);
    const headers = checkFetchHeaders(given, v4);
    const body = checkFetchBody(method, sent);
    const write = method === 'GET' ? undefined : { method, body, check: () => this.checkWrite() };
    write?.check();
    const secret = this.secretFor(keyId, url);
    const release = this.limiter.takeFetch(this.timers.now());
    if (!release) throw new HostError('RATE_LIMITED', 'Too many requests.');
    const controller = new AbortController();
    // A closed frame ends reads. A write runs to its end: a save must not be cut off.
    const onDispose = () => controller.abort();
    if (!write) this.abort.signal.addEventListener('abort', onDispose);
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
        secret,
        write,
      );
    } finally {
      this.timers.clear(timeout);
      this.abort.signal.removeEventListener('abort', onDispose);
      release();
    }
  }

  // What the app tells the frame

  /** The element's `data` changed (undo, another device). The plugin's own write is not echoed back. */
  dataChanged(): void {
    if (!this.started || this.disposed || !this.inElement) return;
    const { data } = this.block.read();
    if (data === this.lastData || data === this.writing) return;
    this.lastData = data;
    const payload = { data: parseData(data) };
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
    if (this.inElement || !this.options.manifest.fullHeight) return 0;
    return this.options.bottomInset?.() ?? 0;
  }

  /**
   * The person starts or stops using a canvas component. What waits is saved first, as what it was (a step only when
   * it was sent during use), then the undo step ends and the other write window begins.
   */
  setInUse(on: boolean): void {
    if (this.disposed || this.view !== 'canvas' || on === this.inUse) return;
    this.timers.clear(this.writeTimer);
    this.flush();
    this.options.block?.stopCapturing?.();
    this.inUse = on;
  }

  /** Writes what is waiting now: the tab is being hidden or closed. */
  saveNow(): void {
    if (this.disposed) return;
    this.timers.clear(this.writeTimer);
    this.flush();
    this.session?.flush();
    this.settingsQueue?.flush();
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
    this.settingsQueue?.flush();
    this.unwatchSettings?.();
    this.disposed = true;
    this.abort.abort();
    for (const id of [...this.watches.keys()]) this.unwatch(id);
  }
}

/** Stored data that isn't JSON leaves the plugin empty; the stored value stays until it saves. */
function parseData(data: string): unknown {
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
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
