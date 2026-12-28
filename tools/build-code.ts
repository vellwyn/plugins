/**
 * The one way a plugin's code is bundled: `build`, `check`, `preview` and publishing all use it.
 *
 * The app runs the bundle as a classic script in a closed frame, so `import.meta` is replaced here. A plugin may
 * add a `build.json` beside its manifest to leave out parts that a library only loads when asked:
 * `{ "leaveOut": ["^some-package$", "/locales/"] }`, regular expressions tested against the import path.
 */
import { join } from 'node:path';

async function leftOut(folder: string): Promise<RegExp | null> {
  const file = Bun.file(join(folder, 'build.json'));
  if (!(await file.exists())) return null;
  const options = (await file.json()) as Record<string, unknown>;
  const list = options.leaveOut;
  if (
    Object.keys(options).some((key) => key !== 'leaveOut') ||
    !Array.isArray(list) ||
    !list.every((entry) => typeof entry === 'string' && entry)
  ) {
    throw new Error('build.json takes only "leaveOut", a list of regular expressions.');
  }
  return list.length ? new RegExp(list.join('|')) : null;
}

/** The whole build result; `metafile` lists what went into the bundle. */
export async function bundle(folder: string, metafile = false) {
  const filter = await leftOut(folder);
  const result = await Bun.build({
    entrypoints: [join(folder, 'src/index.ts')],
    target: 'browser',
    format: 'iife',
    minify: true,
    metafile,
    define: {
      'import.meta.url': '"about:blank"',
      'import.meta.env': '{"PROD":true,"MODE":"production"}',
      // Bun would write the folder of the computer that builds it, so the bytes would differ on every computer.
      __dirname: '"/"',
      __filename: '"/index.js"',
    },
    plugins: filter
      ? [
          {
            name: 'leave-out',
            setup(build) {
              build.onResolve({ filter }, (args) => ({ path: args.path, namespace: 'left-out' }));
              build.onLoad({ filter: /.*/, namespace: 'left-out' }, () => ({
                contents: 'export default {};',
                loader: 'js',
              }));
            },
          },
        ]
      : [],
  });
  const output = result.outputs[0];
  if (!result.success || !output)
    throw new AggregateError(result.logs, `bundling ${folder} failed`);
  return { output, metafile: result.metafile };
}

export async function buildCode(folder: string): Promise<Uint8Array> {
  const { output } = await bundle(folder);
  return new Uint8Array(await output.arrayBuffer());
}
