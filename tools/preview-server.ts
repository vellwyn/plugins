/** The preview's local server: a fixed set of routes from memory, on this machine only. */
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { inlineScript, renderFramePage } from '../sandbox/frame/page';
import type { PluginManifest } from '../sandbox/manifest';
import { bundle, tooLarge } from './bundle';
import { pluginPath } from './folders';
import { readManifest } from './manifest-problems';
import type { PreviewAnswer, PreviewState, Size } from './preview-page';
import { formatProblem } from './problems';

export interface PreviewOptions {
  root: string;
  folder: string;
  port: number;
  data: string | null;
  database: PreviewState['database'];
  block: string | null;
  /** Canvas components only: the size of the box. */
  size?: Size | null;
  answers?: PreviewAnswer[];
  denyWrites?: boolean;
  watch: boolean;
}

async function script(entry: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dirname, entry)],
    target: 'browser',
    format: 'iife',
    minify: true,
  });
  const output = result.outputs[0];
  if (!result.success || !output) throw new AggregateError(result.logs, `bundling ${entry} failed`);
  return await output.text();
}

type Built = { manifest: PluginManifest; code: string } | { problems: string[] };

/** The same checks as `build`: a manifest the app refuses, a script that can't be built or is too large. */
async function build(root: string, folder: string): Promise<Built> {
  const { manifest, problems } = await readManifest(root, folder);
  if (!manifest) return { problems: problems.map(formatProblem) };
  try {
    const code = await bundle(join(root, pluginPath(folder)));
    const large = tooLarge(code.length, manifest.apiVersion);
    if (large) return { problems: [large] };
    return { manifest, code: new TextDecoder().decode(code) };
  } catch (error) {
    const logs = error instanceof AggregateError ? error.errors : [error];
    return { problems: logs.map((log) => String((log as Error).message ?? log)) };
  }
}

/** Changes of name, size or time of any file in the plugin's folder. */
async function stamp(folder: string): Promise<string> {
  const parts: string[] = [];
  for (const file of new Bun.Glob('**/*').scanSync({ cwd: folder })) {
    if (/(^|\/)(node_modules|dist)\//.test(file)) continue;
    const info = await Bun.file(join(folder, file))
      .stat()
      .catch(() => null);
    if (info) parts.push(`${file}:${info.size}:${info.mtimeMs}`);
  }
  return parts.sort().join('|');
}

export async function startPreview(options: PreviewOptions) {
  const { root, folder } = options;
  const first = await build(root, folder);
  if ('problems' in first) throw new Error(first.problems.join('\n'));
  if (options.size && !first.manifest.canvas) {
    throw new Error('--size is for a canvas component, and this plugin has none.');
  }

  const loader = inlineScript(await script('../sandbox/frame/loader.ts'));
  const framePage = renderFramePage(loader, createHash('sha256').update(loader).digest('base64'));
  const policy = framePage.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1];
  const page = await Bun.file(join(import.meta.dirname, 'preview.html')).text();
  const pageScript = await script('preview-page.ts');

  const state: PreviewState = {
    version: 1,
    run: randomUUID(),
    folder,
    ...first,
    problems: [],
    data: options.data,
    database: options.database,
    block: options.block,
    size: options.size ?? null,
    answers: options.answers ?? [],
    denyWrites: options.denyWrites ?? false,
  };

  const send = (body: string, type: string, headers: Record<string, string> = {}) =>
    new Response(body, {
      headers: {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        ...headers,
      },
    });
  const routes: Record<string, () => Response> = {
    '/': () => send(page, 'text/html'),
    '/page.js': () => send(pageScript, 'text/javascript'),
    // The same headers as the app sends with its frame page.
    '/plugin-frame.html': () =>
      send(framePage, 'text/html', {
        'content-security-policy': `${policy}; sandbox allow-scripts; frame-ancestors 'self'`,
        'x-frame-options': 'SAMEORIGIN',
      }),
    '/state.json': () => send(JSON.stringify(state), 'application/json'),
    '/version': () => send(String(state.version), 'text/plain'),
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port,
    fetch(request) {
      const host = request.headers.get('host');
      // Another site can point its own name at 127.0.0.1; only these two names are us.
      if (host !== `127.0.0.1:${server.port}` && host !== `localhost:${server.port}`) {
        return new Response('Forbidden', { status: 403 });
      }
      const route = new URL(request.url).pathname;
      const handler = Object.hasOwn(routes, route) ? routes[route] : undefined;
      if (!handler || (request.method !== 'GET' && request.method !== 'HEAD')) {
        return new Response('Not found', { status: 404 });
      }
      return handler();
    },
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  if (options.watch) {
    let seen = await stamp(join(root, pluginPath(folder)));
    const poll = async () => {
      const now = await stamp(join(root, pluginPath(folder)));
      if (now !== seen) {
        seen = now;
        const next = await build(root, folder);
        if ('problems' in next) {
          state.problems = next.problems;
          console.log(next.problems.join('\n'));
        } else {
          Object.assign(state, next, { problems: [] });
          console.log('Rebuilt.');
        }
        state.version += 1;
      }
      if (!stopped) timer = setTimeout(poll, 500);
    };
    timer = setTimeout(poll, 500);
  }

  return {
    url: `http://127.0.0.1:${server.port}/`,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      server.stop(true);
    },
  };
}
