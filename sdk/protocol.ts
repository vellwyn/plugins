/** The bridge between the app and a plugin frame, version 2. No dependencies. */
export const API_VERSION = 2;

export const PERMISSIONS = [
  'database:pick',
  'storage',
  'network',
  'documents',
  'pages',
  'files',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type ErrorCode =
  | 'PERMISSION_DENIED'
  | 'READ_ONLY'
  | 'TOO_LARGE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'BAD_REQUEST'
  | 'UNSUPPORTED'
  | 'NOT_SAVED';

/** One of the plugin's own documents, as `documents.list` returns it. */
export interface DocumentInfo {
  id: string;
  type: string;
  title: string;
  /** Milliseconds since 1970. */
  updatedAt: number;
}

export const METHODS = [
  'block.setData',
  'block.setFallback',
  'ui.resize',
  'ui.toast',
  'ui.openUrl',
  'ui.leaveFocus',
  'ui.pickDatabase',
  'database.query',
  'database.watch',
  'database.unwatch',
  'storage.get',
  'storage.set',
  'storage.delete',
  'net.fetch',
  // Version 2
  'document.update',
  'document.setPreview',
  'files.put',
  'files.get',
  'ui.saveFile',
  'documents.list',
  'documents.create',
  'documents.open',
] as const;
export type Method = (typeof METHODS)[number];

export interface PluginTheme {
  mode: 'light' | 'dark';
  /** Token name to CSS color. */
  colors: Record<string, string>;
  radius: string;
  font: string;
}

/** Where the frame is: a block in a page, a plugin's document, or its page in the sidebar. */
export type PluginView = 'block' | 'document' | 'page';

/** A key combination of the app that wins over the plugin. The frame sends back only `name`. */
export interface AppShortcut {
  name: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** `KeyboardEvent.code`. */
  code: string;
}

export interface RecordChanges {
  set: Record<string, unknown>;
  delete: string[];
}

export interface InitMessage {
  type: 'init';
  apiVersion: number;
  pluginId: string;
  view: PluginView;
  /** The block type, or the document type outside a block. */
  blockType: string;
  data: unknown;
  readOnly: boolean;
  /** Pixels the app covers at the bottom of the frame. Above 0 only with `fullHeight` in the manifest. */
  bottomInset: number;
  theme: PluginTheme;
  locale: string;
  granted: Permission[];
  /** A document's records when it opened. */
  records?: Record<string, unknown>;
  shortcuts?: AppShortcut[];
  /** The plugin's bundle. */
  code: string;
}

export type HostEvent =
  | { type: 'event'; event: 'data.changed'; payload: { data: unknown } }
  | { type: 'event'; event: 'theme.changed'; payload: { theme: PluginTheme } }
  | { type: 'event'; event: 'readOnly.changed'; payload: { readOnly: boolean } }
  | { type: 'event'; event: 'bottomInset.changed'; payload: { bottomInset: number } }
  | { type: 'event'; event: 'database.changed'; payload: { databaseId: string } }
  | { type: 'event'; event: 'database.revoked'; payload: { databaseId: string } }
  | { type: 'event'; event: 'document.changed'; payload: RecordChanges }
  | { type: 'event'; event: 'shortcuts.changed'; payload: { shortcuts: AppShortcut[] } };

export type ResponseMessage =
  | { type: 'response'; id: number; ok: true; result: unknown }
  | { type: 'response'; id: number; ok: false; error: { code: ErrorCode; message: string } };

export type HostMessage = InitMessage | HostEvent | ResponseMessage;

export type FrameMessage =
  | { type: 'ready' }
  | { type: 'stopped' }
  | { type: 'shortcut'; name: string }
  | { type: 'request'; id: number; method: Method; params?: unknown };

export interface DatabaseProperty {
  id: string;
  name: string;
  type: string;
  options?: { id: string; name: string; color?: string }[];
}
export interface DatabaseRow {
  id: string;
  title: string;
  values: Record<string, unknown>;
}
export interface DatabaseResult {
  properties: DatabaseProperty[];
  rows: DatabaseRow[];
}
export interface FetchResult {
  status: number;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
}
