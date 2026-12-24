/** Makes a small working plugin to start from: `bun run new <folder> [--name "My plugin"]`. */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const RESERVED = [
  'sdk',
  'sandbox',
  'tools',
  'docs',
  'dist',
  'node_modules',
  'github',
  'chart',
  'countdown',
];

function fail(message: string): never {
  console.error(`${message}\nUsage: bun run new <folder> [--name "My plugin"]`);
  process.exit(1);
}

const args = process.argv.slice(2);
let title: string | undefined;
const at = args.indexOf('--name');
if (at >= 0) {
  title = args[at + 1]?.trim();
  if (!title || title.length > 60) fail('--name takes 1 to 60 characters.');
  args.splice(at, 2);
}
const [folder, ...extra] = args;
if (!folder || extra.length) fail('Give one folder name.');
if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(folder)) {
  fail(
    'A folder name is 1 to 40 lowercase letters, digits and hyphens, and starts with a letter or digit.',
  );
}
if (RESERVED.includes(folder)) fail(`"${folder}" is a name this repository uses itself.`);
if (existsSync(join(root, folder))) fail(`"${folder}" already exists.`);
title ??= (folder[0]?.toUpperCase() ?? '') + folder.slice(1).replace(/-/g, ' ');

const manifest = {
  id: `example.${folder}`,
  name: title,
  version: '1.0.0',
  apiVersion: 1,
  description: 'A counter. Change this to what your plugin does.',
  permissions: [],
  network: [],
  blocks: [{ type: folder, name: title, defaultHeight: 120 }],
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

const index = `import type { Vellwyn } from ${q('../../sdk/sdk')};
import { el, mount } from ${q('../../sdk/ui')};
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

const files = {
  'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
  'src/index.ts': index,
  'src/logic.ts': logic,
  'logic.test.ts': test,
};
for (const [file, text] of Object.entries(files)) {
  const path = join(root, folder, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { flag: 'wx' });
}

console.log(`Made ${folder}/ (${Object.keys(files).join(', ')}).

Next:
  1. Change ${folder}/manifest.json and the code in ${folder}/src/.
  2. bun run check ${folder}
  3. bun run build ${folder}`);
