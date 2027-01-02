/**
 * Makes a small working plugin to start from: `bun run new <folder> [--name "My plugin"]` makes a block, with
 * `--document` a plugin whose documents are full pages (a list that keeps one record per item), and with `--canvas`
 * a canvas component.
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { folderName, pluginPath } from './folders';

const root = join(import.meta.dirname, '..');

function fail(message: string): never {
  console.error(
    `${message}\nUsage: bun run new <folder> [--document | --canvas] [--name "My plugin"]`,
  );
  process.exit(1);
}

const args = process.argv.slice(2);
let title: string | undefined;
const has = (name: string) => {
  const at = args.indexOf(name);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const page = has('--page');
// A page's starter is the document one, with a sidebar item on top.
const document = has('--document') || page;
const canvas = has('--canvas');
if (canvas && document) fail('--canvas makes a component only: leave out --document and --page.');
const at = args.indexOf('--name');
if (at >= 0) {
  title = args[at + 1]?.trim();
  if (!title || title.length > 60) fail('--name takes 1 to 60 characters.');
  args.splice(at, 2);
}
const [given, ...extra] = args;
if (!given || extra.length) fail('Give one folder name.');
const folder = folderName(given);
if (!folder || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(folder)) {
  fail(
    'A folder name is 1 to 40 lowercase letters, digits and hyphens, and starts with a letter or digit.',
  );
}
const place = pluginPath(folder);
if (existsSync(join(root, place))) fail(`"${place}" already exists.`);
title ??= (folder[0]?.toUpperCase() ?? '') + folder.slice(1).replace(/-/g, ' ');

const manifest = {
  id: `example.${folder}`,
  name: title,
  version: '1.0.0',
  ...(document
    ? {
        apiVersion: 2,
        description: 'A shared list. Change this to what your plugin does.',
        permissions: page ? ['documents', 'pages'] : ['documents'],
        network: [],
        documents: [{ type: folder, name: title }],
        ...(page ? { pages: [{ id: folder, name: title, document: folder }] } : {}),
      }
    : canvas
      ? {
          apiVersion: 3,
          description: 'A counter on the canvas. Change this to what your plugin does.',
          permissions: [],
          network: [],
          canvas: [
            {
              type: folder,
              name: title,
              defaultWidth: 220,
              defaultHeight: 140,
              minWidth: 140,
              minHeight: 100,
            },
          ],
        }
      : {
          apiVersion: 1,
          description: 'A counter. Change this to what your plugin does.',
          permissions: [],
          network: [],
          blocks: [{ type: folder, name: title, defaultHeight: 120 }],
        }),
};

const q = (path: string) => `'${path}'`;

const logic = `/** Everything that needs no page, so \`bun test\` can check it. */
export interface Data {
  count: number;
}

/** The block's data may hold anything: an older version or another tool wrote it. */
export function read(data: unknown): Data {
  const count = (data as { count?: unknown } | null)?.count;
  return { count: typeof count === 'number' && Number.isSafeInteger(count) ? count : 0 };
}

export const add = (data: Data, by: number): Data => ({ count: data.count + by });

/** What people without the plugin see in the page. */
export const fallbackText = (data: Data): string => \`Count: \${data.count}\`;
`;

const index = `import type { Vellwyn } from ${q('../../../sdk/sdk')};
import { el, mount } from ${q('../../../sdk/ui')};
import { add, type Data, fallbackText, read } from ${q('./logic')};

declare const vellwyn: Vellwyn;

// The app doesn't send your own writes back, so the block keeps what it shows.
let data = read(vellwyn.data);
let problem = '';

async function save(next: Data): Promise<void> {
  const before = data;
  data = next;
  problem = '';
  redraw();
  try {
    await vellwyn.block.setData(next, { fallback: { text: fallbackText(next) } });
  } catch (error) {
    // A request can be refused: the page was locked, or the value is too large.
    data = before;
    problem = error instanceof Error ? error.message : 'Could not save.';
    redraw();
  }
}

const button = (label: string, name: string, by: number) =>
  el('button', { type: 'button', 'aria-label': name, click: () => void save(add(data, by)) }, label);

const redraw = mount((root) => {
  const controls = vellwyn.readOnly
    ? el('p', { class: 'muted' }, 'This page can only be read.')
    : el('div', { class: 'row' }, button('-', 'Take one away', -1), button('+', 'Add one', 1));
  root.replaceChildren(
    el('p', { class: 'big' }, String(data.count)),
    controls,
    ...(problem ? [el('p', { class: 'muted', role: 'status' }, problem)] : []),
  );
});

// Undo, or a change from another device.
vellwyn.onData(() => {
  data = read(vellwyn.data);
  redraw();
});
// Text wraps differently at another width, and the block doesn't get taller by itself.
let width = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === width) return;
  width = innerWidth;
  redraw();
});
redraw();
`;

const test = `import { describe, expect, test } from ${q('bun:test')};
import { add, fallbackText, read } from ${q('./src/logic')};

describe(${q('counter')}, () => {
  test(${q('reads empty or broken data as zero')}, () => {
    expect(read(null)).toEqual({ count: 0 });
    expect(read({ count: 'many' })).toEqual({ count: 0 });
  });

  test(${q('counts and describes')}, () => {
    expect(fallbackText(add(read({ count: 2 }), 1))).toBe(${q('Count: 3')});
  });
});
`;

const listLogic = `/** Everything that needs no page, so \`bun test\` can check it. */
import { clip, escapeXml } from ${q('../../../sdk/ui')};

/** One record per item: two people changing different items never overwrite each other. */
export interface Item {
  text: string;
  done: boolean;
  /** When it was added, to keep the order. */
  at: number;
}
export type Items = Map<string, Item>;

const PREFIX = 'item:';
export const keyOf = (id: string): string => PREFIX + id;

/** A record may hold anything: an older version or another device wrote it. */
export function readItem(value: unknown): Item | null {
  const item = value as Partial<Item> | null;
  if (typeof item?.text !== 'string') return null;
  return {
    text: item.text,
    done: item.done === true,
    at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0,
  };
}

export interface Changes {
  set: Record<string, unknown>;
  delete: string[];
}

/** \`items\` with what someone else changed. */
export function apply(items: Items, changes: Changes): Items {
  const next = new Map(items);
  for (const [key, value] of Object.entries(changes.set)) {
    const item = key.startsWith(PREFIX) ? readItem(value) : null;
    if (item) next.set(key.slice(PREFIX.length), item);
  }
  for (const key of changes.delete) next.delete(key.slice(PREFIX.length));
  return next;
}

export const readItems = (records: Record<string, unknown>): Items =>
  apply(new Map(), { set: records, delete: [] });

export const sorted = (items: Items): [string, Item][] =>
  [...items].sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1));

/** What search finds and what people without the plugin read. The app takes 20,000 characters. */
export const previewText = (items: Items): string =>
  clip(
    sorted(items)
      .map(([, item]) => (item.done ? \`(done) \${item.text}\` : item.text))
      .join(\`\\\\n\`),
    20_000,
  );

/** The picture of the page in lists: the first lines only, so it stays far under 100 KB. */
export function previewSvg(items: Items): string {
  const lines = sorted(items).slice(0, 8);
  // A gray that reads on a light and on a dark card.
  const rows = lines.map(([, item], i) => {
    const text = escapeXml(clip(\`\${item.done ? '[x]' : '[ ]'} \${item.text}\`, 36));
    return \`<text x="12" y="\${24 + i * 20}" font-size="14" font-family="sans-serif" fill="#8b8b8b">\${text}</text>\`;
  });
  const height = 40 + Math.max(lines.length - 1, 0) * 20;
  return \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 \${height}">\${rows.join('')}</svg>\`;
}
`;

const listIndex = `import type { Vellwyn } from ${q('../../../sdk/sdk')};
import { el, mount } from ${q('../../../sdk/ui')};
import { apply, type Item, keyOf, previewSvg, previewText, readItems, sorted } from ${q('./logic')};

declare const vellwyn: Vellwyn;

/** A pause in typing ends an edit, and so does leaving the field. */
const PAUSE_MS = 1000;

let items = readItems(vellwyn.document.records);
/** Items with typing that isn't saved yet. Changes from others don't touch their text. */
const drafts = new Set<string>();

interface Row {
  line: HTMLLIElement;
  box: HTMLInputElement;
  text: HTMLInputElement;
  remove: HTMLButtonElement;
  at: number;
  timer?: ReturnType<typeof setTimeout>;
}
const rows = new Map<string, Row>();

const status = el('p', { class: 'muted', role: 'status' });
const fail = (error: unknown) => {
  status.textContent = error instanceof Error ? error.message : 'Could not save.';
};

/** Writes changed records and the preview. The app merges quick writes by itself. */
function save(set: Record<string, Item>, gone: string[] = []): void {
  status.textContent = '';
  vellwyn.document.update({ set, delete: gone }).catch(fail);
  vellwyn.document
    .setPreview({ text: previewText(items), svg: previewSvg(items) })
    .catch(() => {});
}

function commit(id: string): void {
  const row = rows.get(id);
  if (!row) return;
  clearTimeout(row.timer);
  drafts.delete(id);
  if (vellwyn.readOnly) return redraw();
  const before = items.get(id);
  const item = { text: row.text.value, done: row.box.checked, at: row.at };
  if (before && before.text === item.text && before.done === item.done) return redraw();
  items.set(id, item);
  save({ [keyOf(id)]: item });
  redraw();
}

function remove(id: string): void {
  clearTimeout(rows.get(id)?.timer);
  drafts.delete(id);
  items.delete(id);
  save({}, [keyOf(id)]);
  redraw();
  field.focus();
}

function makeRow(id: string, at: number): Row {
  const box = el('input', { type: 'checkbox', 'aria-label': 'Done', change: () => commit(id) });
  const text = el('input', {
    type: 'text',
    'aria-label': 'Item',
    maxlength: '500',
    input: () => {
      drafts.add(id);
      const row = rows.get(id);
      if (!row) return;
      clearTimeout(row.timer);
      row.timer = setTimeout(() => commit(id), PAUSE_MS);
    },
    change: () => commit(id),
    keydown: (event) => {
      const key = event as KeyboardEvent;
      // Enter also picks a word while typing Japanese or Chinese.
      if (key.key === 'Enter' && !key.isComposing) field.focus();
    },
  });
  const button = el(
    'button',
    { type: 'button', 'aria-label': 'Remove', click: () => remove(id) },
    'x',
  );
  return { line: el('li', {}, box, text, button), box, text, remove: button, at };
}

function add(): void {
  const value = field.value.trim();
  if (!value || vellwyn.readOnly) return;
  // Not a count: two devices adding at once must not get the same id.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const item = { text: value, done: false, at: Date.now() };
  items.set(id, item);
  field.value = '';
  save({ [keyOf(id)]: item });
  redraw();
}

const field = el('input', {
  type: 'text',
  'aria-label': 'New item',
  placeholder: 'New item',
  maxlength: '500',
  keydown: (event) => {
    const key = event as KeyboardEvent;
    if (key.key === 'Enter' && !key.isComposing) add();
  },
});
const adding = el('div', { class: 'row' }, field, el('button', { type: 'button', click: add }, 'Add'));

// Saving a file needs a click: the app refuses it otherwise.
const download = el(
  'button',
  {
    type: 'button',
    click: () => {
      const bytes = new TextEncoder().encode(previewText(items));
      vellwyn.ui.saveFile('list', bytes, 'text/plain').catch(fail);
    },
  },
  'Download',
);

const list = el('ul');
const empty = el('p', { class: 'muted' }, 'Nothing here yet.');
const locked = el('p', { class: 'muted' }, 'This page can only be read.');
const styles = el(
  'style',
  {},
  'ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}' +
    'li{display:flex;gap:8px;align-items:center}li input[type=text]{flex:1;min-width:0}' +
    '.row input[type=text]{flex:1;min-width:0}main{max-width:640px;margin:0 auto}[hidden]{display:none!important}',
);

/** Changes what is on screen in place: rebuilding would move the caret out of the field being typed in. */
function draw(root: HTMLElement): void {
  if (!list.isConnected) {
    document.head.append(styles);
    root.append(locked, list, empty, adding, el('div', { class: 'row' }, download), status);
  }
  // An item someone else removed stays while it is being typed in: saving brings it back.
  for (const [id, row] of rows) {
    if (items.has(id) || drafts.has(id)) continue;
    row.line.remove();
    rows.delete(id);
  }
  const shown: [string, number][] = [
    ...sorted(items).map(([id, item]): [string, number] => [id, item.at]),
    ...[...drafts].filter((id) => !items.has(id)).map((id): [string, number] => [id, rows.get(id)?.at ?? 0]),
  ].sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1));
  shown.forEach(([id, at], place) => {
    let row = rows.get(id);
    if (!row) {
      row = makeRow(id, at);
      rows.set(id, row);
    }
    if (list.children[place] !== row.line) list.insertBefore(row.line, list.children[place] ?? null);
    const item = items.get(id);
    if (item) {
      row.box.checked = item.done;
      if (!drafts.has(id) && row.text.value !== item.text) row.text.value = item.text;
    }
    row.box.disabled = vellwyn.readOnly;
    row.text.readOnly = vellwyn.readOnly;
    row.remove.hidden = vellwyn.readOnly;
  });
  empty.hidden = shown.length > 0;
  adding.hidden = vellwyn.readOnly;
  locked.hidden = !vellwyn.readOnly;
}

const redraw = mount(draw);

// Another person, another device or another window.
vellwyn.document.onChange((changes) => {
  items = apply(items, changes);
  redraw();
});
redraw();
`;

const listTest = `import { describe, expect, test } from ${q('bun:test')};
import { apply, previewSvg, previewText, readItems, sorted } from ${q('./src/logic')};

const items = readItems({
  'item:b': { text: 'second', done: true, at: 2 },
  'item:a': { text: 'first <&>', done: false, at: 1 },
  'item:c': 'not an item',
  other: { text: 'not mine' },
});

describe(${q('list')}, () => {
  test(${q('reads only what is an item, in the order added')}, () => {
    expect(sorted(items).map(([id]) => id)).toEqual(['a', 'b']);
  });

  test(${q('merges changes of others')}, () => {
    const next = apply(items, {
      set: { 'item:a': { text: 'changed', done: false, at: 1 } },
      delete: ['item:b'],
    });
    expect([...next.keys()]).toEqual(['a']);
    expect(next.get('a')?.text).toBe('changed');
  });

  test(${q('describes itself, with markup escaped')}, () => {
    expect(previewText(items)).toBe(\`first <&>\\\\n(done) second\`);
    expect(previewSvg(items)).toContain('first &lt;&amp;&gt;');
  });
});
`;

const componentLogic = `/** Everything that needs no page, so \`bun test\` can check it. */
export interface Data {
  count: number;
}

/** The component's data may hold anything: an older version or another tool wrote it. */
export function read(data: unknown): Data {
  const count = (data as { count?: unknown } | null)?.count;
  return { count: typeof count === 'number' && Number.isSafeInteger(count) ? count : 0 };
}

export const add = (data: Data, by: number): Data => ({ count: data.count + by });

/**
 * What shows wherever the component doesn't run: other devices, public share links and AI agents (the text only).
 * Both are public on a shared canvas, so put nothing here that shouldn't be.
 */
export function fallback(data: Data): { text: string; svg: string } {
  const text = \`Count: \${data.count}\`;
  // A gray that reads on a light and on a dark canvas.
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 140">' +
    '<rect x="1" y="1" width="218" height="138" rx="10" fill="none" stroke="#8b8b8b"/>' +
    '<text x="110" y="80" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#8b8b8b">' +
    \`\${text}</text></svg>\`;
  return { text, svg };
}
`;

const componentIndex = `import { mountCanvas } from ${q('../../../sdk/canvas')};
import type { Vellwyn } from ${q('../../../sdk/sdk')};
import { el } from ${q('../../../sdk/ui')};
import { add, type Data, fallback, read } from ${q('./logic')};

declare const vellwyn: Vellwyn;

// The app doesn't send your own writes back, so the component keeps what it shows.
let data = read(vellwyn.data);
let problem = '';

/** Save on each change: what is saved only when the component closes may be lost. */
async function save(next: Data): Promise<void> {
  const before = data;
  data = next;
  problem = '';
  redraw();
  try {
    await vellwyn.block.setData(next, { fallback: fallback(next) });
  } catch (error) {
    // A request can be refused: the canvas is read-only, or full.
    data = before;
    problem = error instanceof Error ? error.message : 'Could not save.';
    redraw();
  }
}

const button = (label: string, name: string, by: number) =>
  el('button', { type: 'button', 'aria-label': name, click: () => void save(add(data, by)) }, label);

// The frame is see-through, so the component draws its own card, in the theme's colors. Don't set color-scheme.
const styles = el(
  'style',
  {},
  '.card{box-sizing:border-box;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;' +
    'background:var(--card);border:1px solid var(--border);border-radius:10px;padding:8px;overflow:hidden}' +
    '.count{font-size:32px;font-weight:600;line-height:1}.row{display:flex;gap:6px}' +
    '.note{color:var(--muted-foreground);font-size:12px;margin:0}',
);

const redraw = mountCanvas((root) => {
  if (!styles.isConnected) document.head.append(styles);
  const controls = vellwyn.readOnly
    ? el('p', { class: 'note' }, 'This canvas can only be read.')
    : el('div', { class: 'row' }, button('-', 'Take one away', -1), button('+', 'Add one', 1));
  root.replaceChildren(
    el(
      'div',
      { class: 'card' },
      el('div', { class: 'count' }, String(data.count)),
      controls,
      ...(problem ? [el('p', { class: 'note', role: 'status' }, problem)] : []),
    ),
  );
});

// Undo, or a change from another device.
vellwyn.onData(() => {
  data = read(vellwyn.data);
  redraw();
});
redraw();
`;

const componentTest = `import { describe, expect, test } from ${q('bun:test')};
import { add, fallback, read } from ${q('./src/logic')};

describe(${q('counter')}, () => {
  test(${q('reads empty or broken data as zero')}, () => {
    expect(read(null)).toEqual({ count: 0 });
    expect(read({ count: 'many' })).toEqual({ count: 0 });
  });

  test(${q('counts, and describes itself where it does not run')}, () => {
    const shown = fallback(add(read({ count: 2 }), 1));
    expect(shown.text).toBe(${q('Count: 3')});
    expect(shown.svg).toContain(shown.text);
  });
});
`;

const files = {
  'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
  'src/index.ts': document ? listIndex : canvas ? componentIndex : index,
  'src/logic.ts': document ? listLogic : canvas ? componentLogic : logic,
  'logic.test.ts': document ? listTest : canvas ? componentTest : test,
};
for (const [file, text] of Object.entries(files)) {
  const path = join(root, place, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { flag: 'wx' });
}

console.log(`Made ${place}/ (${Object.keys(files).join(', ')}).

Next:
  1. Change ${place}/manifest.json and the code in ${place}/src/.
  2. bun run preview ${folder}
  3. bun run check ${folder}
  4. bun run build ${folder}`);
