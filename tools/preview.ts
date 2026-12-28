/**
 * Runs a plugin on a local page, in the app's sandbox with its limits: `bun run preview <folder>`. With `--shot` it
 * takes pictures instead of opening anything, using an installed Chrome, Chromium or Edge.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { folderName, pluginPath } from './folders';
import { startPreview } from './preview-server';
import { findBrowser, type Step, shoot } from './preview-shot';

const root = join(import.meta.dirname, '..');
const USAGE = `Usage: bun run preview <folder> [--port <n>] [--database sample|empty] [--data '<json>' | @file]
       [--block <type>] [--shot [--click "<name>"] [--type "<label>=<text>"] [--json]]`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let given: string | undefined;
let port = 0;
let shot = false;
let json = false;
let data: string | null = null;
let database: 'sample' | 'empty' | null = null;
let block: string | null = null;
const steps: Step[] = [];

while (args.length) {
  const arg = args.shift() as string;
  const value = () => args.shift() ?? fail(`${arg} needs a value.`);
  if (arg === '--shot') shot = true;
  else if (arg === '--json') json = true;
  else if (arg === '--port') port = Number(value());
  else if (arg === '--block') block = value();
  else if (arg === '--database') {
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
