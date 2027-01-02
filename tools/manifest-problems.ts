/** Reads a plugin's manifest.json and reports everything the app would refuse, by the app's own rules. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isReservedId, MAX_HOSTS, manifestSchema, type PluginManifest } from '../sandbox/manifest';
import { API_VERSION, PERMISSIONS } from '../sdk/protocol';
import { pluginPath } from './folders';
import type { Problem } from './problems';

/** The plugins this repository ships. Only they may use an id that starts with `vellwyn.`. */
export const OWN_PLUGINS = ['github', 'chart', 'countdown', 'timer'];

const CANVAS_RULE = 'a whole number of pixels from 40 to 2000';

const HOST_RULE =
  'an exact public host name such as api.github.com: no wildcard, scheme, port, path or IP address, and nothing ending in .local, .internal or .localhost';

const RULES: Record<string, string> = {
  id: 'lowercase words joined by dots, at most 100 characters, such as example.hello',
  name: 'text of 1 to 60 characters',
  version: 'a version such as 1.0.0, at most 32 characters',
  apiVersion:
    '1, or 2 for documents and menu pages, 3 for "canvas", and 4 for settings, keys and writing',
  description: 'text of at most 200 characters',
  author: 'text of at most 100 characters',
  icon: 'an SVG as text that starts with <svg, at most 8 KB',
  permissions: `a list without repeats of: ${PERMISSIONS.join(', ')}`,
  'permissions.*': `one of: ${PERMISSIONS.join(', ')}`,
  network: `a list of at most ${MAX_HOSTS} hosts`,
  'network.*': HOST_RULE,
  documents: 'a list of 1 to 5 documents',
  'documents.*': 'an object with type, name and, optionally, keywords and extension',
  'documents.*.type': 'lowercase letters, digits and hyphens, 1 to 40 characters',
  'documents.*.name': 'text of 1 to 60 characters',
  'documents.*.keywords': 'a list of at most 20 words',
  'documents.*.keywords.*': 'text of at most 40 characters',
  'documents.*.extension':
    'a file ending of lowercase letters and digits, not one a program or web page uses',
  fullHeight: 'true or false; needs documents or pages',
  pages: 'a list of 1 to 3 pages',
  'pages.*': 'an object with id, name and, optionally, icon and document',
  'pages.*.id': 'lowercase letters, digits and hyphens, 1 to 40 characters',
  'pages.*.name': 'text of 1 to 60 characters',
  'pages.*.icon': 'an SVG as text that starts with <svg, at most 8 KB',
  'pages.*.document': 'the type of one of the documents',
  blocks: 'a list of 1 to 20 blocks',
  'blocks.*': 'an object with type, name, defaultHeight and, optionally, keywords',
  'blocks.*.type': 'lowercase letters, digits and hyphens, 1 to 40 characters',
  'blocks.*.name': 'text of 1 to 60 characters',
  'blocks.*.keywords': 'a list of at most 20 words',
  'blocks.*.keywords.*': 'text of at most 40 characters',
  'blocks.*.defaultHeight': 'a number of pixels from 40 to 1200',
  canvas: 'a list of 1 to 20 canvas components',
  'canvas.*':
    'an object with type, name, defaultWidth, defaultHeight and, optionally, keywords, minWidth, minHeight and lockRatio',
  'canvas.*.type': 'lowercase letters, digits and hyphens, 1 to 40 characters',
  'canvas.*.name': 'text of 1 to 60 characters',
  'canvas.*.keywords': 'a list of at most 20 words',
  'canvas.*.keywords.*': 'text of at most 40 characters',
  'canvas.*.defaultWidth': CANVAS_RULE,
  'canvas.*.defaultHeight': CANVAS_RULE,
  'canvas.*.minWidth': 'a whole number of pixels, at least 40 and at most defaultWidth',
  'canvas.*.minHeight': 'a whole number of pixels, at least 40 and at most defaultHeight',
  'canvas.*.lockRatio': 'true or false',
  secrets: 'a list of 1 to 5 secrets; needs the "secrets" permission',
  'secrets.*': 'an object with id, name, host, header, format and, optionally, help',
  'secrets.*.id': 'lowercase letters, digits and hyphens, starting with a letter, at most 32',
  'secrets.*.name': 'text of 1 to 40 characters',
  'secrets.*.host': 'one of the hosts in "network"',
  'secrets.*.header':
    'a header name such as Authorization, not one the plugin sets itself or a browser refuses',
  'secrets.*.format': 'printable ASCII of at most 200 characters with {secret} exactly once',
  'secrets.*.help': 'an https address of at most 500 characters, without a user name or password',
};

/** Rules that compare fields, by the message the app's schema gives: what to say and what to do. */
const ACROSS: Record<string, [message: string, fix: string, field?: string]> = {
  'needs blocks, documents, pages or canvas': [
    'The plugin offers nothing.',
    'Add "blocks", "documents", "pages" or "canvas".',
  ],
  'canvas needs apiVersion 3': [
    '"canvas" needs "apiVersion" 3.',
    'Set "apiVersion" to 3.',
    'apiVersion',
  ],
  'documents and pages need apiVersion 2': [
    '"documents" and "pages" need "apiVersion" 2.',
    'Set "apiVersion" to 2, or higher: 3 with "canvas", 4 with settings, keys or writing.',
    'apiVersion',
  ],
  'duplicate canvas type': [
    'Two canvas components have the same "type".',
    'Give every component its own type.',
    'canvas',
  ],
  'the minimum size is over the default size': [
    'The minimum size of a canvas component is over its default size.',
    'Make minWidth and minHeight at most defaultWidth and defaultHeight.',
    'canvas',
  ],
  'secrets, settings and writing need apiVersion 4': [
    'Secrets, settings and "network:write" need "apiVersion" 4.',
    'Set "apiVersion" to 4.',
    'apiVersion',
  ],
  'secrets need the permission': [
    '"secrets" needs the "secrets" permission.',
    'Add "secrets" to "permissions".',
    'permissions',
  ],
  'the secrets permission needs secrets': [
    'The "secrets" permission is there without "secrets".',
    'Add "secrets", or remove the permission.',
    'permissions',
  ],
  'duplicate secret id': ['Two secrets have the same "id".', 'Give each its own id.', 'secrets'],
  'a secret names a host that is not in network': [
    'A secret names a host that is not in "network".',
    'Add the host to "network".',
    'secrets',
  ],
  'network:write needs a network host': [
    '"network:write" needs at least one host in "network".',
    'Add the host, or remove "network:write".',
    'network',
  ],
};

const TOP_FIELDS = Object.keys(RULES).filter((k) => !k.includes('.'));
const ITEM_FIELDS: Record<string, string[]> = {
  blocks: ['type', 'name', 'keywords', 'defaultHeight'],
  documents: ['type', 'name', 'keywords', 'extension'],
  pages: ['id', 'name', 'icon', 'document'],
  secrets: ['id', 'name', 'host', 'header', 'format', 'help'],
  canvas: [
    'type',
    'name',
    'keywords',
    'defaultWidth',
    'defaultHeight',
    'minWidth',
    'minHeight',
    'lockRatio',
  ],
};

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next[j] = Math.min(change, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1);
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

function closest(word: string, known: string[]): string | undefined {
  const scored = known
    .map((name) => [distance(word.toLowerCase(), name.toLowerCase()), name] as const)
    .sort((a, b) => a[0] - b[0]);
  const best = scored[0];
  return best && best[0] <= 3 ? best[1] : undefined;
}

/** Where every key and list item starts, by its path. The text is known to be valid JSON. */
function positions(text: string): Map<string, number> {
  const tokens = [...text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+/g)];
  const found = new Map<string, number>();
  let next = 0;
  const value = (path: string[]) => {
    const open = tokens[next++]?.[0];
    if (open !== '{' && open !== '[') return;
    for (let item = 0; next < tokens.length; item++) {
      const token = tokens[next];
      if (token?.[0] === '}' || token?.[0] === ']') break;
      const name = open === '{' ? (JSON.parse(token?.[0] ?? '""') as string) : String(item);
      const inner = [...path, name];
      found.set(inner.join('.'), token?.index ?? 0);
      if (open === '{') next += 2;
      value(inner);
      if (tokens[next]?.[0] === ',') next++;
    }
    next++;
  };
  value([]);
  return found;
}

/** The line of the key at `path`, or of the closest thing around it when it is missing. */
function lineOf(text: string, path: string[]): number | undefined {
  const found = positions(text);
  for (let length = path.length; length > 0; length--) {
    const at = found.get(path.slice(0, length).join('.'));
    if (at !== undefined) return text.slice(0, at).split('\n').length;
  }
  return undefined;
}

export async function readManifest(
  root: string,
  folder: string,
): Promise<{ manifest?: PluginManifest; problems: Problem[] }> {
  const file = `${pluginPath(folder)}/manifest.json`;
  const problems: Problem[] = [];
  const add = (code: string, message: string, fix: string, field?: string, line?: number) => {
    problems.push({
      level: 'error',
      code,
      file,
      message,
      fix,
      ...(field ? { field } : {}),
      ...(line ? { line } : {}),
    });
  };

  let text: string;
  try {
    text = await readFile(join(root, file), 'utf8');
  } catch {
    add('manifest-missing', `${file} can't be read.`, 'Add the file. `bun run new` writes one.');
    return { problems };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    add('manifest-json', `Not valid JSON: ${(error as Error).message}`, 'Fix the JSON syntax.');
    return { problems };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    add('manifest-json', 'The manifest must be a JSON object.', 'Wrap the fields in { }.');
    return { problems };
  }
  const object = raw as Record<string, unknown>;
  const parsed = manifestSchema.safeParse(raw);

  for (const issue of parsed.success ? [] : parsed.error.issues) {
    const path = issue.path.map(String);
    const field = path.join('.');
    if (issue.code === 'unrecognized_keys') {
      const known = ITEM_FIELDS[path[0] ?? ''] ?? TOP_FIELDS;
      for (const name of issue.keys) {
        const near = closest(name, known);
        add(
          'manifest-unknown-field',
          `Unknown field "${name}"${field ? ` in ${field}` : ''}.`,
          near
            ? `Did you mean "${near}"? Unknown fields are refused.`
            : `Remove it. The fields are: ${known.join(', ')}.`,
          field ? `${field}.${name}` : name,
          lineOf(text, [...path, name]),
        );
      }
      continue;
    }
    const across = issue.code === 'custom' ? ACROSS[issue.message] : undefined;
    if (across) {
      const [message, fix, name] = across;
      const at = path.length ? path : name ? [name] : [];
      add('manifest-invalid', message, fix, at.join('.') || undefined, lineOf(text, at));
      continue;
    }
    // The network permission rule has no path; it is checked below, also when other fields fail.
    if (!field) continue;
    let value: unknown = raw;
    for (const part of path) value = (value as Record<string, unknown> | undefined)?.[part];
    const rule = RULES[field.replace(/\.\d+/g, '.*')] ?? 'see docs/reference.md';
    const shown = value === undefined ? '' : ` (${JSON.stringify(value).slice(0, 60)})`;
    add(
      'manifest-field',
      value === undefined ? `"${field}" is missing.` : `"${field}" is not valid${shown}.`,
      `It must be ${rule}.`,
      field,
      lineOf(text, path),
    );
  }

  const { network, permissions, id, apiVersion } = object;
  if (
    Array.isArray(network) &&
    network.length > 0 &&
    !(Array.isArray(permissions) && permissions.includes('network'))
  ) {
    add(
      'manifest-network-permission',
      '"network" lists hosts, but "permissions" has no "network".',
      'Add "network" to "permissions", or remove the hosts.',
      'permissions',
      lineOf(text, ['network']),
    );
  }
  const own = OWN_PLUGINS.includes(folder) && id === `vellwyn.${folder}`;
  if (typeof id === 'string' && isReservedId(id) && !own) {
    add(
      'manifest-reserved-id',
      `The id "${id}" is reserved: the app refuses ids that start with "vellwyn.".`,
      `Use your own, such as example.${folder}.`,
      'id',
      lineOf(text, ['id']),
    );
  }
  if (typeof apiVersion === 'number' && Number.isInteger(apiVersion) && apiVersion > API_VERSION) {
    add(
      'manifest-api-version',
      `"apiVersion" ${apiVersion} is newer than the app supports (${API_VERSION}).`,
      `Set "apiVersion" to ${API_VERSION}.`,
      'apiVersion',
      lineOf(text, ['apiVersion']),
    );
  }

  // A rule that names no field must still stop the build, which goes by the list being empty.
  if (!parsed.success && problems.length === 0) {
    add(
      'manifest-invalid',
      `The app refuses this manifest: ${parsed.error.issues.map((i) => i.message).join(', ')}.`,
      'Compare it with docs/reference.md.',
    );
  }

  return parsed.success && problems.length === 0
    ? { manifest: parsed.data, problems }
    : { problems };
}
