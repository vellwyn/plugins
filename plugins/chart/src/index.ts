import type { DatabaseResult } from '../../../sdk/protocol';
import type { Vellwyn } from '../../../sdk/sdk';
import { clip, el, mount } from '../../../sdk/ui';
import {
  type Config,
  defaultGroup,
  groupable,
  groups,
  type Kind,
  type Measure,
  numeric,
  readConfig,
  summary,
  total,
} from './data';
import { type Colors, drawChart } from './draw';

declare const vellwyn: Vellwyn;

const REVOKED = "This database is encrypted or in the trash, so the chart can't read it";
const FALLBACK_TEXT_MAX = 2000;
const UNREADABLE = "The chart can't read this database";

let config = readConfig(vellwyn.data);
let result: DatabaseResult | null = null;
let problem: string | null = null;
let settings = false;
let watching = '';
let saved = '';
/** The frame's width as last seen; a hidden block reports 0 and keeps it. */
let width = innerWidth;

const series = () => {
  const p = vellwyn.palette;
  return [p.blue, p.green, p.orange, p.purple, p.red, p.pink, p.teal, p.gray];
};
const themeColors = (): Colors => ({
  text: vellwyn.theme.colors.foreground ?? '',
  muted: vellwyn.theme.colors['muted-foreground'] ?? '',
  grid: vellwyn.theme.colors.border ?? '',
  series: series(),
});
const fixedColors = (): Colors => {
  const { gray } = vellwyn.palette;
  return { text: gray, muted: gray, grid: gray, series: series() };
};

/** Without a width the picture is the full one: what is saved doesn't depend on the screen it was made on. */
const picture = (c: Config, r: DatabaseResult, colors: Colors, available?: number) =>
  drawChart(c.kind, groups(r, c), total(r, c), colors, summary(r, c), available);

/** Keeps the block's data and fallback in step with what is shown. */
function save(): void {
  if (vellwyn.readOnly || !config) return;
  const fallback = result
    ? {
        text: clip(summary(result, config), FALLBACK_TEXT_MAX),
        svg: picture(config, result, fixedColors()),
      }
    : undefined;
  if (fallback && new TextEncoder().encode(fallback.svg).length > 32 * 1024) fallback.svg = '';
  const next = JSON.stringify([config, fallback]);
  if (next === saved) return;
  saved = next;
  void vellwyn.block
    .setData(
      config,
      fallback
        ? { fallback: { text: fallback.text, ...(fallback.svg ? { svg: fallback.svg } : {}) } }
        : {},
    )
    .catch(() => {});
}

let loading = 0;
async function load(): Promise<void> {
  const current = config;
  if (!current) return redraw();
  const run = ++loading;
  try {
    if (watching !== current.databaseId) {
      if (watching) void vellwyn.database.unwatch(watching).catch(() => {});
      watching = current.databaseId;
      void vellwyn.database.watch(current.databaseId).catch(() => {});
    }
    const next = await vellwyn.database.query(
      current.databaseId,
      current.viewId ? { viewId: current.viewId } : {},
    );
    if (run !== loading) return;
    result = next;
    problem = null;
    if (!current.groupBy) current.groupBy = defaultGroup(next.properties);
  } catch {
    if (run !== loading) return;
    result = null;
    problem = UNREADABLE;
  }
  redraw();
  if (result) save();
}

function change(patch: Partial<Config>): void {
  if (!config) return;
  config = { ...config, ...patch };
  redraw();
  save();
}

async function choose(): Promise<void> {
  try {
    const picked = await vellwyn.ui.pickDatabase();
    if (!picked) return;
    config = {
      databaseId: picked.databaseId,
      title: picked.title,
      kind: config?.kind ?? 'bar',
      groupBy: '',
      measure: 'count',
    };
    saved = '';
    result = null;
    problem = null;
    watching = '';
    await load();
  } catch (error) {
    void vellwyn.ui.toast((error as Error).message).catch(() => {});
  }
}

const select = (
  name: string,
  options: readonly (readonly [string, string])[],
  value: string,
  onChange: (value: string) => void,
) =>
  el(
    'label',
    {},
    name,
    el(
      'select',
      { change: (e) => onChange((e.target as HTMLSelectElement).value) },
      ...options.map(([id, label]) => el('option', { value: id, selected: id === value }, label)),
    ),
  );

const measureKey = (m: Measure) =>
  m === 'count' ? 'count' : 'sum' in m ? `sum:${m.sum}` : `avg:${m.avg}`;
const measureOf = (key: string): Measure => {
  const [op, id = ''] = key.split(/:(.*)/);
  return op === 'sum' ? { sum: id } : op === 'avg' ? { avg: id } : 'count';
};

function panel(c: Config, r: DatabaseResult): HTMLElement {
  return el(
    'div',
    { class: 'row' },
    select(
      'Chart',
      [
        ['bar', 'Bar'],
        ['line', 'Line'],
        ['donut', 'Donut'],
        ['number', 'Number'],
      ],
      c.kind,
      (kind) => change({ kind: kind as Kind }),
    ),
    c.kind === 'number'
      ? null
      : select(
          'Group by',
          groupable(r.properties).map((p) => [p.id, p.name] as const),
          c.groupBy,
          (groupBy) => change({ groupBy }),
        ),
    select(
      'Value',
      [
        ['count', 'Count of rows'],
        ...numeric(r.properties).flatMap((p) => [
          [`sum:${p.id}`, `Sum of ${p.name}`] as const,
          [`avg:${p.id}`, `Average of ${p.name}`] as const,
        ]),
      ],
      measureKey(c.measure),
      (key) => change({ measure: measureOf(key) }),
    ),
    el('button', { type: 'button', click: () => void choose() }, 'Change database'),
  );
}

const redraw = mount((root) => {
  const writable = !vellwyn.readOnly;
  const chooser = writable
    ? el(
        'button',
        { type: 'button', class: 'primary', click: () => void choose() },
        'Choose a database',
      )
    : null;
  if (!config) {
    return root.replaceChildren(
      el('p', { class: 'muted' }, 'No database chosen'),
      ...(chooser ? [chooser] : []),
    );
  }
  if (problem) {
    return root.replaceChildren(
      el('p', { class: 'muted' }, problem),
      ...(chooser ? [chooser] : []),
    );
  }
  if (!result) return root.replaceChildren(el('p', { class: 'muted' }, 'Loading'));
  const toggle = writable
    ? el(
        'button',
        {
          type: 'button',
          'aria-expanded': String(settings),
          click: () => {
            settings = !settings;
            redraw();
          },
        },
        'Settings',
      )
    : null;
  const chart = el('div');
  // Built by `drawChart` with every value escaped; it lives in this frame only.
  chart.innerHTML = picture(
    config,
    result,
    themeColors(),
    // The frame less the padding of `<main>`.
    width > 0 ? width - 24 : undefined,
  );
  root.replaceChildren(
    el('div', { class: 'top' }, el('strong', {}, config.title || 'Chart'), toggle),
    ...(settings && writable ? [panel(config, result)] : []),
    chart,
  );
});

vellwyn.onData(() => {
  const next = readConfig(vellwyn.data);
  const moved = next?.databaseId !== config?.databaseId || next?.viewId !== config?.viewId;
  config = next;
  if (moved) void load();
  else redraw();
});
vellwyn.database.onChange(({ databaseId }) => {
  if (databaseId === config?.databaseId) void load();
});
vellwyn.database.onRevoked(({ databaseId }) => {
  if (databaseId !== config?.databaseId) return;
  loading++;
  result = null;
  problem = REVOKED;
  saved = '';
  // The page is still readable by the server, so the old numbers must not stay in it.
  if (!vellwyn.readOnly) void vellwyn.block.setFallback({ text: REVOKED }).catch(() => {});
  redraw();
});

// Another width needs another picture, and the block's height follows.
addEventListener('resize', () => {
  if (innerWidth === 0 || innerWidth === width) return;
  width = innerWidth;
  redraw();
});
redraw();
void load();
