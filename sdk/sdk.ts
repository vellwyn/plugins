import {
  API_VERSION,
  type DatabaseResult,
  type DocumentInfo,
  type ErrorCode,
  type FetchMethod,
  type FetchResult,
  type HostMessage,
  type InitMessage,
  type Method,
  type PluginTheme,
  type RecordChanges,
  type SettingsScope,
} from './protocol';

/** Fixed colors for fallback SVGs: each reads on a light and on a dark card. */
export const FALLBACK_PALETTE = {
  blue: '#3b82f6',
  green: '#22a06b',
  orange: '#d9822b',
  purple: '#8b5cf6',
  red: '#e5484d',
  pink: '#d6409f',
  teal: '#0d9488',
  gray: '#8b8b8b',
} as const;

export class PluginError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
  }
}

export interface Fallback {
  text: string;
  svg?: string;
}

/**
 * The `vellwyn` object inside the frame. It only sends requests: every check is the host's, so plugin code that
 * skips this object and posts messages itself gains nothing.
 */
export function createSdk(init: InitMessage, send: (message: unknown) => void) {
  let nextId = 0;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const listeners = new Map<string, Set<(payload: never) => void>>();
  const state = {
    data: init.data,
    readOnly: init.readOnly,
    bottomInset: init.bottomInset,
    theme: init.theme as PluginTheme,
  };

  const call = <T>(method: Method, params?: unknown): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      try {
        send({ type: 'request', id, method, params });
      } catch {
        pending.delete(id);
        reject(new PluginError('BAD_REQUEST', 'The value can not be sent.'));
      }
    });

  const on =
    <T>(event: string) =>
    (callback: (payload: T) => void): (() => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(callback as (payload: never) => void);
      return () => set.delete(callback as (payload: never) => void);
    };

  const receive = (message: HostMessage): void => {
    if (message.type === 'response') {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      if (message.ok) waiting.resolve(message.result);
      else waiting.reject(new PluginError(message.error.code, message.error.message));
      return;
    }
    if (message.type !== 'event') return;
    if (message.event === 'data.changed') state.data = message.payload.data;
    if (message.event === 'theme.changed') state.theme = message.payload.theme;
    if (message.event === 'readOnly.changed') state.readOnly = message.payload.readOnly;
    if (message.event === 'bottomInset.changed') state.bottomInset = message.payload.bottomInset;
    for (const callback of listeners.get(message.event) ?? []) callback(message.payload as never);
  };

  const vellwyn = Object.freeze({
    apiVersion: API_VERSION,
    pluginId: init.pluginId,
    view: init.view,
    blockType: init.blockType,
    locale: init.locale,
    granted: Object.freeze([...init.granted]),
    palette: FALLBACK_PALETTE,
    get data() {
      return state.data;
    },
    get readOnly() {
      return state.readOnly;
    },
    get bottomInset() {
      return state.bottomInset;
    },
    get theme() {
      return state.theme;
    },
    onData: on<{ data: unknown }>('data.changed'),
    onTheme: on<{ theme: PluginTheme }>('theme.changed'),
    onReadOnly: on<{ readOnly: boolean }>('readOnly.changed'),
    onBottomInset: on<{ bottomInset: number }>('bottomInset.changed'),
    block: Object.freeze({
      setData: (data: unknown, options?: { fallback?: Fallback }) =>
        call<void>('block.setData', { data, fallback: options?.fallback }),
      setFallback: (fallback: Fallback) => call<void>('block.setFallback', fallback),
    }),
    ui: Object.freeze({
      resize: (height: number) => call<void>('ui.resize', { height }),
      toast: (message: string) => call<void>('ui.toast', { message }),
      openUrl: (url: string) => call<void>('ui.openUrl', { url }),
      leaveFocus: () => call<void>('ui.leaveFocus'),
      saveFile: (name: string, bytes: Uint8Array, type: string) =>
        call<void>('ui.saveFile', { name, bytes, type }),
      pickDatabase: () => call<{ databaseId: string; title: string } | null>('ui.pickDatabase'),
    }),
    database: Object.freeze({
      query: (databaseId: string, options?: { viewId?: string; limit?: number }) =>
        call<DatabaseResult>('database.query', { databaseId, ...options }),
      watch: (databaseId: string) => call<void>('database.watch', { databaseId }),
      unwatch: (databaseId: string) => call<void>('database.unwatch', { databaseId }),
      onChange: on<{ databaseId: string }>('database.changed'),
      onRevoked: on<{ databaseId: string }>('database.revoked'),
    }),
    settings: Object.freeze({
      get: (scope: SettingsScope) => call<Record<string, unknown>>('settings.get', { scope }),
      set: (scope: SettingsScope, key: string, value: unknown) =>
        call<void>('settings.set', { scope, key, value }),
      canSet: (scope: SettingsScope) => call<boolean>('settings.canSet', { scope }),
      onChange: on<{ scope: SettingsScope; values: Record<string, unknown> }>('settings.changed'),
    }),
    secrets: Object.freeze({
      /** Whether the person gave the app a key for this id. The plugin never gets the key. */
      status: (id: string) => call<'set' | 'not-set' | 'unavailable'>('secrets.status', { id }),
      /** Opens the app's dialog for the key. Needs a click in the plugin. */
      request: (id: string) => call<'saved' | 'cancelled'>('secrets.request', { id }),
    }),
    storage: Object.freeze({
      get: (key: string) => call<unknown>('storage.get', { key }),
      set: (key: string, value: unknown) => call<void>('storage.set', { key, value }),
      delete: (key: string) => call<void>('storage.delete', { key }),
    }),
    document: Object.freeze({
      /** The records when the document opened; `onChange` tells what others changed since. */
      records: init.records ?? {},
      update: (changes: { set?: Record<string, unknown>; delete?: string[] }) =>
        call<void>('document.update', changes),
      onChange: on<RecordChanges>('document.changed'),
      setPreview: (preview: Fallback) => call<void>('document.setPreview', preview),
    }),
    documents: Object.freeze({
      list: () => call<DocumentInfo[]>('documents.list'),
      create: (type: string, title: string) => call<string>('documents.create', { type, title }),
      open: (id: string) => call<void>('documents.open', { id }),
    }),
    files: Object.freeze({
      put: (bytes: Uint8Array, type: string) => call<string>('files.put', { bytes, type }),
      get: (ref: string) => call<{ bytes: Uint8Array; type: string } | null>('files.get', { ref }),
    }),
    net: Object.freeze({
      fetch: (
        url: string,
        options?: {
          method?: FetchMethod;
          headers?: Record<string, string>;
          body?: string | Uint8Array;
          secret?: string;
        },
      ) =>
        call<FetchResult>('net.fetch', {
          url,
          method: options?.method,
          headers: options?.headers,
          body: options?.body,
          secret: options?.secret,
        }),
    }),
  });

  return { vellwyn, receive };
}

export type Vellwyn = ReturnType<typeof createSdk>['vellwyn'];
