/** The one bundling both `build` and `check` use. The published plugins are built exactly like this. */
import { join } from 'node:path';

export const MAX_BUNDLE_BYTES = 1024 * 1024;

export async function bundle(folder: string): Promise<Uint8Array> {
  const result = await Bun.build({
    entrypoints: [join(folder, 'src/index.ts')],
    target: 'browser',
    format: 'iife',
    minify: true,
  });
  const output = result.outputs[0];
  if (!result.success || !output) throw new AggregateError(result.logs, 'bundling failed');
  return new Uint8Array(await output.arrayBuffer());
}
