/** What the chart shows, from a query's rows. No DOM here, so it is tested on its own. */
import type { DatabaseProperty, DatabaseResult, DatabaseRow } from '../../../sdk/protocol';

export type Kind = 'bar' | 'line' | 'donut' | 'number';
export type Measure = 'count' | { sum: string } | { avg: string };

export interface Config {
  databaseId: string;
  title: string;
  viewId?: string | undefined;
  kind: Kind;
  groupBy: string;
  measure: Measure;
}

export interface Group {
  label: string;
  value: number;
}

export const MAX_GROUPS = 20;
const GROUPABLE = [
  'select',
  'status',
  'multi_select',
  'person',
  'checkbox',
  'date',
  'created_time',
  'edited_time',
  'text',
  'url',
  'email',
  'phone',
  'number',
];

export const groupable = (properties: readonly DatabaseProperty[]) =>
  properties.filter((p) => GROUPABLE.includes(p.type));
export const numeric = (properties: readonly DatabaseProperty[]) =>
  properties.filter((p) => p.type === 'number');

/** A block's data may hold anything: an agent or an import can write it. */
export function readConfig(data: unknown): Config | null {
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d.databaseId !== 'string' || !d.databaseId) return null;
  const measure = (d.measure ?? {}) as { sum?: unknown; avg?: unknown };
  return {
    databaseId: d.databaseId,
    title: typeof d.title === 'string' ? d.title : '',
    viewId: typeof d.viewId === 'string' ? d.viewId : undefined,
    kind: d.kind === 'line' || d.kind === 'donut' || d.kind === 'number' ? d.kind : 'bar',
    groupBy: typeof d.groupBy === 'string' ? d.groupBy : '',
    measure:
      typeof measure.sum === 'string'
        ? { sum: measure.sum }
        : typeof measure.avg === 'string'
          ? { avg: measure.avg }
          : 'count',
  };
}

/** The first status or select property, else the first that can group. */
export function defaultGroup(properties: readonly DatabaseProperty[]): string {
  const options = groupable(properties);
  return (options.find((p) => p.type === 'status' || p.type === 'select') ?? options[0])?.id ?? '';
}

function labels(property: DatabaseProperty, value: unknown): string[] {
  const name = (id: string) => property.options?.find((o) => o.id === id)?.name ?? id;
  if (property.type === 'checkbox') return [value === true ? 'Checked' : 'Unchecked'];
  if (Array.isArray(value)) {
    const found = value.filter((v): v is string => typeof v === 'string').map(name);
    if (found.length) return found;
  } else if (typeof value === 'string' && value) return [name(value)];
  else if (typeof value === 'number') return [String(value)];
  else if (value && typeof value === 'object') {
    const { start } = value as { start?: unknown };
    if (typeof start === 'string') return [start.slice(0, 10)];
  }
  return [`No ${property.name}`];
}

function aggregate(rows: readonly DatabaseRow[], measure: Measure): number {
  if (measure === 'count') return rows.length;
  const id = 'sum' in measure ? measure.sum : measure.avg;
  const values = rows.map((r) => r.values[id]).filter((v): v is number => typeof v === 'number');
  const sum = values.reduce((a, b) => a + b, 0);
  const result = 'sum' in measure ? sum : values.length ? sum / values.length : 0;
  return Math.round(result * 100) / 100;
}

export function total(result: DatabaseResult, config: Config): number {
  return aggregate(result.rows, config.measure);
}

export function groups(result: DatabaseResult, config: Config): Group[] {
  const property = result.properties.find((p) => p.id === config.groupBy);
  if (!property) return [];
  const byLabel = new Map<string, DatabaseRow[]>();
  for (const row of result.rows) {
    for (const label of labels(property, row.values[property.id])) {
      const list = byLabel.get(label);
      if (list) list.push(row);
      else byLabel.set(label, [row]);
    }
  }
  const entries = [...byLabel];
  if (property.options?.length) {
    const order = property.options.map((o) => o.name);
    const at = (label: string) => order.indexOf(label) + 1 || order.length + 1;
    entries.sort(([a], [b]) => at(a) - at(b));
  } else if (['date', 'created_time', 'edited_time', 'number'].includes(property.type)) {
    entries.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  } else entries.sort(([, a], [, b]) => b.length - a.length);
  const shown = entries.length > MAX_GROUPS ? entries.slice(0, MAX_GROUPS - 1) : entries;
  const rest = entries.slice(shown.length).flatMap(([, rows]) => rows);
  if (rest.length) shown.push(['Other', rest]);
  return shown.map(([label, rows]) => ({ label, value: aggregate(rows, config.measure) }));
}

export function measureName(result: DatabaseResult, config: Config): string {
  const { measure } = config;
  if (measure === 'count') return 'Rows';
  const id = 'sum' in measure ? measure.sum : measure.avg;
  const name = result.properties.find((p) => p.id === id)?.name ?? 'Value';
  return `${'sum' in measure ? 'Sum' : 'Average'} of ${name}`;
}

export function summary(result: DatabaseResult, config: Config): string {
  const what = `${config.title ? `${config.title}: ` : ''}${measureName(result, config)}`;
  if (config.kind === 'number') return `${what} ${total(result, config)}`;
  const by = result.properties.find((p) => p.id === config.groupBy)?.name;
  const parts = groups(result, config).map((g) => `${g.label} ${g.value}`);
  return `${what}${by ? ` by ${by}` : ''}: ${parts.join(', ') || 'no rows'}`;
}
