/** The limits of plugin settings, one set for the server and the app. */
import { utf8Length } from './plugin-block';

export const SETTINGS_KEY = /^[A-Za-z0-9._-]{1,64}$/;

export const SETTINGS_LIMITS = {
  /** Keys and values of one plugin in one scope, as JSON. */
  bytes: 64 * 1024,
  keys: 100,
  /** One `PATCH` to the server. */
  requestBytes: 80 * 1024,
  /** All personal settings of all plugins together. */
  personalTotalBytes: 1024 * 1024,
  depth: 30,
};

/** The size of one scope. The server's count is the one that counts. */
export function settingsSize(entries: Iterable<readonly [string, unknown]>): number {
  let size = 0;
  for (const [key, value] of entries) size += utf8Length(key) + utf8Length(JSON.stringify(value));
  return size;
}

/**
 * Whether a scope may go from `before` to `after`. Two devices that were offline can go over a limit together, so
 * deleting and making values smaller still works there.
 */
export function settingsFit(
  before: ReadonlyMap<string, unknown>,
  after: ReadonlyMap<string, unknown>,
): boolean {
  if (after.size > SETTINGS_LIMITS.keys && after.size > before.size) return false;
  const size = settingsSize(after);
  return size <= SETTINGS_LIMITS.bytes || size <= settingsSize(before);
}

/**
 * Whether a parsed JSON value can be stored as it is: not nested too deep, no number that JSON can't write and no
 * text a database refuses (a NUL or half a character).
 */
export function isStorableValue(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value !== 'object' || depth >= SETTINGS_LIMITS.depth) return false;
  return Object.entries(value).every(
    ([key, child]) => isStorableValue(key) && isStorableValue(child, depth + 1),
  );
}
