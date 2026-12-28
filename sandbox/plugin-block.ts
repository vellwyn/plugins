/**
 * The plugin block's attributes and their limits. No dependencies: everything that reads a plugin block reads
 * through here. A value that fails its limit reads as empty, so content written by another client or a hostile
 * file can never hand an oversized or malformed value to the UI.
 */
export const PLUGIN_LIMITS = {
  pluginIdLength: 100,
  blockTypeLength: 40,
  versionLength: 32,
  dataBytes: 64 * 1024,
  fallbackTextLength: 2000,
  fallbackSvgBytes: 32 * 1024,
  grants: 10,
  minHeight: 40,
  maxHeight: 1200,
} as const;

export const PLUGIN_ID = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const PLUGIN_BLOCK_TYPE = /^[a-z0-9-]+$/;
export const PLUGIN_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const GRANT = /^db:[A-Za-z0-9_-]{1,64}$/;
// Control characters other than tab and line feed.
const dropControls = (text: string): string =>
  Array.from(text)
    .filter((c) => c === '\t' || c === '\n' || (c >= ' ' && c !== '\u007f'))
    .join('');

export interface PluginBlockAttrs {
  pluginId: string;
  blockType: string;
  pluginVersion: string;
  /** JSON text, `''` when unset. */
  data: string;
  fallbackText: string;
  fallbackSvg: string;
  /** JSON text of `["db:<id>"]`, `''` when empty. Read with `parseGrants`. */
  grants: string;
  height: number | null;
}

export const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const matching = (value: unknown, pattern: RegExp, max: number): string => {
  const text = str(value);
  return text.length <= max && pattern.test(text) ? text : '';
};

export function parseGrants(value: unknown): string[] {
  const text = str(value);
  if (!text || text.length > 2000) return [];
  try {
    const list: unknown = JSON.parse(text);
    if (!Array.isArray(list) || list.length > PLUGIN_LIMITS.grants) return [];
    return list.every((g) => typeof g === 'string' && GRANT.test(g)) ? (list as string[]) : [];
  } catch {
    return [];
  }
}

const checks: { [K in keyof PluginBlockAttrs]: (value: unknown) => PluginBlockAttrs[K] } = {
  pluginId: (v) => matching(v, PLUGIN_ID, PLUGIN_LIMITS.pluginIdLength),
  blockType: (v) => matching(v, PLUGIN_BLOCK_TYPE, PLUGIN_LIMITS.blockTypeLength),
  pluginVersion: (v) => matching(v, PLUGIN_VERSION, PLUGIN_LIMITS.versionLength),
  data: (v) => {
    const text = str(v);
    if (!text || utf8Length(text) > PLUGIN_LIMITS.dataBytes) return '';
    try {
      JSON.parse(text);
      return text;
    } catch {
      return '';
    }
  },
  fallbackText: (v) => {
    const text = dropControls(str(v).replace(/\r\n?/g, '\n'));
    return text.length <= PLUGIN_LIMITS.fallbackTextLength ? text : '';
  },
  fallbackSvg: (v) => {
    const text = str(v);
    return utf8Length(text) <= PLUGIN_LIMITS.fallbackSvgBytes ? text : '';
  },
  grants: (v) => (parseGrants(v).length > 0 ? str(v) : ''),
  height: (v) => {
    const n = typeof v === 'string' && v !== '' ? Number(v) : v;
    return typeof n === 'number' && n >= PLUGIN_LIMITS.minHeight && n <= PLUGIN_LIMITS.maxHeight
      ? n
      : null;
  },
};

export function readPluginAttr<K extends keyof PluginBlockAttrs>(
  name: K,
  value: unknown,
): PluginBlockAttrs[K] {
  return checks[name](value);
}

export function readPluginAttrs(attrs: unknown): PluginBlockAttrs {
  const raw = (attrs ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(checks).map(([name, check]) => [name, check(raw[name])]),
  ) as unknown as PluginBlockAttrs;
}

/** Limits of a plugin document, a page a plugin draws. */
export const DOCUMENT_LIMITS = {
  recordBytes: 256 * 1024,
  recordKeyLength: 200,
  records: 10_000,
  contentBytes: 4 * 1024 * 1024,
  /** The Yjs doc with its history: writes stop here (a sync message may be 8 MB). */
  stateBytes: 6 * 1024 * 1024,
  /** From here the app suggests duplicating the page. */
  stateWarnBytes: 5 * 1024 * 1024,
  previewTextLength: 20_000,
  previewSvgBytes: 100 * 1024,
  fileBytes: 10 * 1024 * 1024,
  saveFileBytes: 20 * 1024 * 1024,
} as const;
