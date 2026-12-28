/** Says whether a plugin is ready: `bun run check <folder>`, with `--json` for the same as data. */
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundle, tooLarge } from './bundle';
import { folderName, pluginPath } from './folders';
import { readManifest } from './manifest-problems';
import { formatProblem, type Problem } from './problems';
import { scan } from './scan';

const root = join(import.meta.dirname, '..');

const args = process.argv.slice(2);
const json = args.includes('--json');
const folder = folderName(args.find((a) => !a.startsWith('--')));
if (!folder) {
  console.error('Usage: bun run check <folder> [--json], for example: bun run check github');
  process.exit(1);
}

/** Where it sits, as the problems name it. */
const place = pluginPath(folder);
const problems: Problem[] = [];
const add = (
  level: Problem['level'],
  code: string,
  message: string,
  fix: string,
  file?: string,
  line?: number,
) =>
  problems.push({
    level,
    code,
    message,
    fix,
    ...(file ? { file } : {}),
    ...(line ? { line } : {}),
  });

const run = (command: string[]) => {
  const done = Bun.spawnSync(command, {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 120_000,
  });
  return { ok: done.exitCode === 0, output: `${done.stdout}${done.stderr}` };
};

const files = (pattern: string) =>
  Array.from(new Bun.Glob(pattern).scanSync({ cwd: join(root, place) }))
    .filter((f) => !/(^|\/)(node_modules|dist)\//.test(f))
    .sort();

const isTest = (file: string) => /[._](test|spec)\.[cm]?[jt]sx?$/.test(file);

function types(): void {
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  if (!existsSync(tsc)) {
    add('error', 'types-not-installed', "TypeScript isn't installed.", 'Run `bun install`.');
    return;
  }
  const result = run([
    process.execPath,
    tsc,
    '--noEmit',
    '--pretty',
    'false',
    '-p',
    'tsconfig.json',
  ]);
  if (result.ok) return;
  let placed = false;
  let current: Problem | undefined;
  for (const line of result.output.split('\n')) {
    const found = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/.exec(line);
    if (found) {
      const [, file = '', row, code, message] = found;
      placed = true;
      current = undefined;
      if (!file.startsWith(`${place}/`)) continue;
      add('error', 'type-error', `${code}: ${message}`, 'Fix the type error.', file, Number(row));
      current = problems.at(-1);
    } else if (current && /^\s+\S/.test(line)) {
      current.message += ` ${line.trim()}`;
    } else if (/^error TS\d+/.test(line)) {
      placed = true;
      add('error', 'type-error', line, 'Fix tsconfig.json or run `bun install`.');
    }
  }
  if (!placed)
    add('error', 'type-error', result.output.trim().slice(0, 500), 'Run `bun run typecheck`.');
}

function tests(): void {
  if (!files('**/*').some(isTest)) {
    add(
      'warning',
      'no-tests',
      'The plugin has no tests.',
      `Add ${place}/logic.test.ts for the code that needs no page.`,
      place,
    );
    return;
  }
  const result = run([process.execPath, 'test', `./${place}/`]);
  if (result.ok) return;
  const lines = result.output
    .split('\n')
    .filter((l) => /^\(fail\)|^error|Expected|Received|^\s+at .*test/.test(l.trim()));
  add(
    'error',
    'tests-failed',
    (lines.length ? lines : result.output.trim().split('\n')).slice(0, 20).join('\n  '),
    `Run \`bun test ./${place}/\` for the full output.`,
    place,
  );
}

async function size(apiVersion: number): Promise<void> {
  if (!existsSync(join(root, place, 'src/index.ts'))) {
    add(
      'error',
      'no-entry',
      "The plugin's script starts at src/index.ts, which doesn't exist.",
      'Add it.',
      `${place}/src/index.ts`,
    );
    return;
  }
  try {
    const code = await bundle(join(root, place));
    const large = tooLarge(code.length, apiVersion);
    if (large) {
      add('error', 'bundle-too-large', large, 'Drop large libraries or data.', place);
    }
  } catch (error) {
    const logs = error instanceof AggregateError ? error.errors : [error];
    for (const log of logs as { message?: string; position?: { file?: string; line?: number } }[]) {
      const at = log.position?.file?.replace(`${root}/`, '');
      add(
        'error',
        'build-failed',
        log.message ?? String(log),
        'Fix the import or the syntax.',
        at ?? place,
        log.position?.line,
      );
    }
  }
}

const path = join(root, place);
if (!existsSync(path) || !statSync(path).isDirectory()) {
  add(
    'error',
    'no-folder',
    `There is no folder "${place}".`,
    `Make it with \`bun run new ${folder}\`.`,
  );
} else {
  const { manifest, problems: found } = await readManifest(root, folder);
  problems.push(...found);
  const sources = await Promise.all(
    files('**/*.{ts,tsx,js,jsx,mjs}')
      .filter((f) => !isTest(f) && !f.endsWith('.d.ts'))
      .map(async (f) => ({
        file: `${place}/${f}`,
        source: await readFile(join(path, f), 'utf8'),
      })),
  );
  for (const problem of scan(sources, manifest)) {
    if (problem.file === 'manifest.json') problem.file = `${place}/manifest.json`;
    problems.push(problem);
  }
  types();
  tests();
  // With mistakes in the manifest, the larger limit: the manifest's own error is enough.
  await size(manifest?.apiVersion ?? 2);
}

const errors = problems.filter((p) => p.level === 'error').length;
const warnings = problems.length - errors;
if (json) {
  console.log(JSON.stringify({ folder, ok: errors === 0, errors, warnings, problems }, null, 2));
} else {
  for (const problem of problems) console.log(formatProblem(problem));
  console.log(
    `${folder}: ${errors === 0 ? 'ready' : 'not ready'}, ${errors} errors, ${warnings} warnings`,
  );
}
process.exitCode = errors === 0 ? 0 : 1;
