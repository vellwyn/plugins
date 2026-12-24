/** The bridge between the app and a plugin frame, version 1. No dependencies. */
export const API_VERSION = 1;

export const PERMISSIONS = ['database:pick', 'storage', 'network'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type ErrorCode =
  | 'PERMISSION_DENIED'
  | 'READ_ONLY'
  | 'TOO_LARGE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'BAD_REQUEST'
  | 'UNSUPPORTED';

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
] as const;
export type Method = (typeof METHODS)[number];

export interface PluginTheme {
  mode: 'light' | 'dark';
  /** Token name to CSS color. */
  colors: Record<string, string>;
  radius: string;
  font: string;
}

export interface InitMessage {
  type: 'init';
  apiVersion: number;
  pluginId: string;
  blockType: string;
  data: unknown;
  readOnly: boolean;
  theme: PluginTheme;
  locale: string;
  granted: Permission[];
  /** The plugin's bundle. */
  code: string;
}

export type HostEvent =
  | { type: 'event'; event: 'data.changed'; payload: { data: unknown } }
  | { type: 'event'; event: 'theme.changed'; payload: { theme: PluginTheme } }
  | { type: 'event'; event: 'readOnly.changed'; payload: { readOnly: boolean } }
  | { type: 'event'; event: 'database.changed'; payload: { databaseId: string } }
  | { type: 'event'; event: 'database.revoked'; payload: { databaseId: string } };

export type ResponseMessage =
  | { type: 'response'; id: number; ok: true; result: unknown }
  | { type: 'response'; id: number; ok: false; error: { code: ErrorCode; message: string } };

export type HostMessage = InitMessage | HostEvent | ResponseMessage;

export type FrameMessage =
  | { type: 'ready' }
  | { type: 'stopped' }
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
