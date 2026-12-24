/** Checks on values that arrive from, or leave for, a plugin frame. */
import { HostError } from './errors';
import type { DatabaseResult } from '../sdk/protocol';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HostError('BAD_REQUEST', 'Expected an object.');
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new HostError('BAD_REQUEST', `${what} must be a string.`);
  return value;
}

/** `true` for what `JSON.stringify` keeps unchanged. Structured clone also carries cycles, maps and dates. */
function isJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || depth > 30) return false;
  if (Array.isArray(value)) return value.every((v) => isJson(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.values(value).every((v) => v === undefined || isJson(v, depth + 1));
}

export function toJson(value: unknown, maxBytes: number): string {
  // A shallow size guard first: a huge value shouldn't be walked and stringified in full.
  if (typeof value === 'string' && value.length > maxBytes) {
    throw new HostError('TOO_LARGE', 'The value is too large.');
  }
  if (!isJson(value, 0)) throw new HostError('BAD_REQUEST', 'The value must be JSON.');
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).length > maxBytes) {
    throw new HostError('TOO_LARGE', 'The value is too large.');
  }
  return json;
}

/** The property types whose values a plugin may see. Everything else (relation, rollup, formula, files) is `null`. */
const PLAIN_TYPES = new Set([
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'checkbox',
  'url',
  'email',
  'phone',
  'unique_id',
  'created_time',
  'edited_time',
  'person',
]);

function plain(value: unknown): unknown {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string');
  if (value && typeof value === 'object') {
    const { start, end } = value as { start?: unknown; end?: unknown };
    if (typeof start === 'string') {
      return typeof end === 'string' ? { start, end } : { start };
    }
  }
  return null;
}

/** Copies only what a plugin may see, whatever the app's reader returned. */
export function cleanDatabase(result: DatabaseResult, limit: number): DatabaseResult {
  const properties = result.properties.map(({ id, name, type, options }) => ({
    id,
    name,
    type,
    ...(options && PLAIN_TYPES.has(type)
      ? {
          options: options.map((o) => ({
            id: o.id,
            name: o.name,
            ...(o.color ? { color: o.color } : {}),
          })),
        }
      : {}),
  }));
  const rows = result.rows.slice(0, limit).map((row) => ({
    id: row.id,
    title: row.title,
    values: Object.fromEntries(
      properties.map((p) => [p.id, PLAIN_TYPES.has(p.type) ? plain(row.values[p.id]) : null]),
    ),
  }));
  return { properties, rows };
}
