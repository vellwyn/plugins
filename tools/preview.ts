/**
 * Runs a plugin on a local page, in the app's sandbox with its limits: `bun run preview <folder>`. With `--shot` it
 * takes pictures instead of opening anything, using an installed Chrome, Chromium or Edge.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { folderName, pluginPath } from './folders';
import type { PreviewAnswer } from './preview-page';
import { startPreview } from './preview-server';
import { findBrowser, type Step, shoot } from './preview-shot';

const root = join(import.meta.dirname, '..');
const USAGE = `Usage: bun run preview <folder> [--port <n>] [--database sample|empty] [--data '<json>' | @file]
       [--block <type>] [--size 320x200] [--answers <file>] [--deny-writes] [--shot [--click "<name>"] [--type "<label>=<text>"] [--json]]`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(1);
}

/** The answers the preview gives instead of the service: see "Trying keys and writes" in docs/reference.md. */
async function readAnswers(file: string): Promise<PreviewAnswer[]> {
  const list = await readFile(file, 'utf8')
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => fail(`Can't read ${file} as JSON.`));
  const fits = (a: unknown) =>
    typeof a === 'object' && a !== null && typeof (a as PreviewAnswer).url === 'string';
  if (!Array.isArray(list) || !list.every(fits)) {
    fail('--answers is a list of objects, each with a "url".');
  }
  return list as PreviewAnswer[];
}

const args = process.argv.slice(2);
let given: string | undefined;
let port = 0;
let shot = false;
let json = false;
let data: string | null = null;
let database: 'sample' | 'empty' | null = null;
let block: string | null = null;
let answers: PreviewAnswer[] = [];
let denyWrites = false;
let size: { width: number; height: number } | null = null;
const steps: Step[] = [];

while (args.length) {
  const arg = args.shift() as string;
  const value = () => args.shift() ?? fail(`${arg} needs a value.`);
  if (arg === '--shot') shot = true;
  else if (arg === '--json') json = true;
  else if (arg === '--port') port = Number(value());
  else if (arg === '--block') block = value();
  else if (arg === '--deny-writes') denyWrites = true;
  else if (arg === '--answers') answers = await readAnswers(value());
  else if (arg === '--size') {
    const found = /^(\d+)x(\d+)$/.exec(value());
    const [width, height] = [Number(found?.[1]), Number(found?.[2])];
    if (!(width >= 40 && width <= 2000 && height >= 40 && height <= 2000)) {
      fail('--size is a width and a height from 40 to 2000, such as 320x200.');
    }
    size = { width, height };
  } else if (arg === '--database') {
    const choice = value();
    if (choice !== 'sample' && choice !== 'empty') fail('--database is "sample" or "empty".');
    database = choice;
  } else if (arg === '--data') {
    const given = value();
    const text = given.startsWith('@')
      ? await readFile(given.slice(1), 'utf8').catch(() => fail(`Can't read ${given.slice(1)}.`))
      : given;
    try {
      data = JSON.stringify(JSON.parse(text));
    } catch {
      fail('--data is not JSON.');
    }
  } else if (arg === '--click') steps.push({ click: value() });
  else if (arg === '--type') {
    const given = value();
    const at = given.indexOf('=');
    if (at < 1) fail('--type takes "<label>=<text>".');
    steps.push({ type: given.slice(0, at), text: given.slice(at + 1) });
  } else if (!arg.startsWith('--') && !given) given = arg;
  else fail(`Unknown argument "${arg}".`);
}
const folder = folderName(given) ?? fail('Give one plugin folder.');
const place = pluginPath(folder);
if (!existsSync(join(root, place))) fail(`There is no folder "${place}".`);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port is a number up to 65535.');
if (!shot && (steps.length || json)) fail('--click, --type and --json need --shot.');

let browser = '';
if (shot) {
  browser =
    findBrowser() ??
    fail(
      'No Chrome, Chromium or Edge found. Set CHROME_PATH to the browser program, or use\n`bun run preview <folder>` without --shot and open the address yourself.',
    );
}

const preview = await startPreview({
  root,
  folder,
  port,
  data,
  database,
  block,
  size,
  answers,
  denyWrites,
  watch: !shot,
}).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});

if (!shot) {
  console.log(
    `${folder}: ${preview.url}\nThe page reloads when a file in ${place}/ changes. Ctrl+C stops.`,
  );
} else {
  try {
    const out = join(root, 'dist', folder, 'preview');
    const result = await shoot({ browser, url: preview.url, out, steps });
    if (json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const picture of result.pictures) console.log(picture);
      for (const error of result.errors) console.log(`error: ${error}`);
      for (const refused of result.refused) console.log(`warning, refused: ${refused}`);
      for (const violation of result.violations) console.log(`warning, blocked: ${violation}`);
      for (const line of result.log) console.log(`log: ${line}`);
      console.log(
        `${folder}: ${result.ok ? 'no errors' : 'failed'}. Open the pictures and look at them.`,
      );
    }
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    preview.stop();
  }
}
