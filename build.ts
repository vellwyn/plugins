/** Builds one plugin the way the published ones are built: `bun run build github`. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundle, MAX_BUNDLE_BYTES } from './tools/bundle';
import { readManifest } from './tools/manifest-problems';
import { formatProblem } from './tools/problems';

const name = process.argv[2];
if (!name || !/^[a-z0-9-]+$/.test(name)) {
  console.error('Usage: bun run build <folder>, for example: bun run build github');
  process.exit(1);
}

const { problems } = await readManifest(import.meta.dirname, name);
if (problems.length > 0) {
  console.error(problems.map(formatProblem).join('\n'));
  process.exit(1);
}

const folder = join(import.meta.dirname, name);
const manifest = await readFile(join(folder, 'manifest.json'));
const code = await bundle(folder);
if (code.length > MAX_BUNDLE_BYTES) {
  console.error(`The bundle is ${code.length} bytes. The app takes at most 1 MB.`);
  process.exit(1);
}

const out = join(import.meta.dirname, 'dist', name);
await mkdir(out, { recursive: true });
await writeFile(join(out, 'bundle.js'), code);
await writeFile(join(out, 'manifest.json'), manifest);
console.log(`dist/${name}/bundle.js  ${code.length} bytes`);
console.log(`sha256 ${createHash('sha256').update(code).digest('hex')}`);
