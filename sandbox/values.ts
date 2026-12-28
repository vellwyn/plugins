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

const tooLarge = () => new HostError('TOO_LARGE', 'The value is too large.');
const notJson = () => new HostError('BAD_REQUEST', 'The value must be JSON.');

/**
 * Refuses what `JSON.stringify` would change: structured clone also carries cycles, maps and dates. It counts as it
 * walks and stops past `max` characters of JSON, since a clone keeps shared references: a few small objects that
 * name each other many times would otherwise take forever to walk and to write out.
 */
function checkJson(value: unknown, max: number): void {
  let left = max;
  const take = (characters: number) => {
    left -= characters;
    if (left < 0) throw tooLarge();
  };
  const walk = (item: unknown, depth: number): void => {
    take(1);
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      take(item.length);
      return;
    }
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || depth > 30) throw notJson();
    if (Array.isArray(item)) {
      // Before the loop: an array with holes can be billions long and hold nothing.
      if (item.length > left) throw tooLarge();
      for (let i = 0; i < item.length; i++) walk(item[i], depth + 1);
      return;
    }
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) throw notJson();
    for (const [key, child] of Object.entries(item)) {
      take(key.length);
      if (child !== undefined) walk(child, depth + 1);
    }
  };
  walk(value, 0);
}

export function toJson(value: unknown, maxBytes: number): string {
  checkJson(value, maxBytes);
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).length > maxBytes) throw tooLarge();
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
