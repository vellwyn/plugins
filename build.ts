/** Builds one plugin the way the published ones are built: `bun run build github`. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundle, tooLarge } from './tools/bundle';
import { folderName, pluginPath } from './tools/folders';
import { readManifest } from './tools/manifest-problems';
import { formatProblem } from './tools/problems';

const name = folderName(process.argv[2]);
if (!name) {
  console.error('Usage: bun run build <name>, for example: bun run build github');
  process.exit(1);
}

const { manifest: parsed, problems } = await readManifest(import.meta.dirname, name);
if (!parsed) {
  console.error(problems.map(formatProblem).join('\n'));
  process.exit(1);
}

const folder = join(import.meta.dirname, pluginPath(name));
const manifest = await readFile(join(folder, 'manifest.json'));
const code = await bundle(folder);
const large = tooLarge(code.length, parsed.apiVersion);
if (large) {
  console.error(large);
  process.exit(1);
}

const out = join(import.meta.dirname, 'dist', name);
await mkdir(out, { recursive: true });
await writeFile(join(out, 'bundle.js'), code);
await writeFile(join(out, 'manifest.json'), manifest);
console.log(`dist/${name}/bundle.js  ${code.length} bytes`);
console.log(`sha256 ${createHash('sha256').update(code).digest('hex')}`);
