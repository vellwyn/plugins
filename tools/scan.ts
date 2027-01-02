/**
 * An early hint about code the sandbox blocks and about permissions. It reads the source as text, so it can miss
 * things and can't follow values built at run time. The sandbox and the app are what enforce these rules.
 */
import type { PluginManifest } from '../sandbox/manifest';
import type { Permission } from '../sdk/protocol';
import type { Problem } from './problems';

/**
 * Two copies of the source with the same length and lines: `bare` has no comments; `code` also has the insides of
 * strings and regular expressions blanked. Code inside `${}` stays in both.
 */
export function strip(source: string): { code: string; bare: string } {
  const code = source.split('');
  const bare = source.split('');
  const blank = (list: string[], from: number, to: number) => {
    for (let i = from; i < to; i++) if (list[i] !== '\n') list[i] = ' ';
  };
  /** Open braces inside each `${}` we are in. */
  const templates: number[] = [];
  let last = '';
  let i = 0;

  const template = () => {
    const start = i;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') i += 2;
      else if (source.startsWith('${', i)) {
        blank(code, start, i);
        templates.push(0);
        i += 2;
        last = '{';
        return;
      } else i++;
    }
    blank(code, start, i);
    i++;
    last = 'x';
  };

  while (i < source.length) {
    const c = source[i] as string;
    if (source.startsWith('//', i) || source.startsWith('/*', i)) {
      const line = source[i + 1] === '/';
      const found = source.indexOf(line ? '\n' : '*/', i + 2);
      const end = found < 0 ? source.length : found + (line ? 0 : 2);
      blank(code, i, end);
      blank(bare, i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < source.length && source[end] !== c && source[end] !== '\n') {
        end += source[end] === '\\' ? 2 : 1;
      }
      blank(code, i + 1, end);
      i = end + 1;
      last = 'x';
    } else if (c === '`') {
      i++;
      template();
    } else if (
      c === '/' &&
      (last === '' || /(?:[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)$/.test(last))
    ) {
      let end = i + 1;
      let inClass = false;
      while (end < source.length && source[end] !== '\n' && (inClass || source[end] !== '/')) {
        if (source[end] === '\\') end++;
        else if (source[end] === '[') inClass = true;
        else if (source[end] === ']') inClass = false;
        end++;
      }
      blank(code, i + 1, end);
      i = end + 1;
      last = 'x';
    } else if (c === '}' && templates.at(-1) === 0) {
      templates.pop();
      i++;
      template();
    } else {
      if (templates.length > 0 && (c === '{' || c === '}')) {
        templates[templates.length - 1] = (templates.at(-1) ?? 0) + (c === '{' ? 1 : -1);
      }
      if (/[\w$]/.test(c)) {
        const word = /[\w$]+/y;
        word.lastIndex = i;
        last = word.exec(source)?.[0] ?? c;
        i += last.length;
        continue;
      }
      if (!/\s/.test(c)) last = c;
      i++;
    }
  }
  return { code: code.join(''), bare: bare.join('') };
}

interface Rule {
  name: string;
  pattern: RegExp;
  /** `code` ignores strings; `bare` also looks inside them (markup and CSS). */
  view: 'code' | 'bare';
  fix: string;
  /** A function name the plugin may define for itself. */
  own?: string;
}

const GLOBAL = String.raw`(?<![\w$.])`;
const WINDOW = String.raw`\b(?:window|globalThis|self)\s*\.\s*`;
/** A global, written alone or through `window`. */
const global_ = (name: string) => new RegExp(`(?:${GLOBAL}|${WINDOW})${name}\\b`, 'g');
const call = (name: string) => new RegExp(`(?:${GLOBAL}|${WINDOW})${name}\\s*\\(`, 'g');
const create = (name: string) => new RegExp(`\\bnew\\s+(?:${WINDOW})?${name}\\b`, 'g');

const NET = 'Use vellwyn.net.fetch, with the "network" permission and the host in "network".';
const KEEP =
  'Use vellwyn.storage (on this device), or vellwyn.block.setData or vellwyn.document.update (saved in the page).';
const DIALOG = 'Draw the question in your plugin, or use vellwyn.ui.toast for a short message.';
const REMOTE =
  'Nothing loads from the network. Put it in the bundle, or fetch it with vellwyn.net.fetch and use a data: URL.';

const RULES: Rule[] = [
  { name: 'fetch', pattern: call('fetch'), view: 'code', fix: NET, own: 'fetch' },
  { name: 'XMLHttpRequest', pattern: create('XMLHttpRequest'), view: 'code', fix: NET },
  { name: 'WebSocket', pattern: create('WebSocket'), view: 'code', fix: NET },
  { name: 'EventSource', pattern: create('EventSource'), view: 'code', fix: NET },
  { name: 'sendBeacon', pattern: /\bsendBeacon\s*\(/g, view: 'code', fix: NET },
  { name: 'localStorage', pattern: global_('localStorage'), view: 'code', fix: KEEP },
  { name: 'sessionStorage', pattern: global_('sessionStorage'), view: 'code', fix: KEEP },
  { name: 'indexedDB', pattern: global_('indexedDB'), view: 'code', fix: KEEP },
  { name: 'document.cookie', pattern: /\bdocument\s*\.\s*cookie\b/g, view: 'code', fix: KEEP },
  {
    name: 'Worker',
    pattern: create('(?:Shared)?Worker'),
    view: 'code',
    fix: 'Workers are blocked. Do the work in the script, in small steps.',
  },
  {
    name: 'serviceWorker',
    pattern: /\bnavigator\s*\.\s*serviceWorker\b/g,
    view: 'code',
    fix: 'Workers are blocked. Remove it.',
  },
  {
    name: 'RTCPeerConnection',
    pattern: /\b(?:webkit|moz)?RTCPeerConnection\b/g,
    view: 'code',
    fix: 'WebRTC is removed from the frame. Remove it.',
  },
  {
    name: '<form>',
    pattern: /<form[\s>/]|\b(?:createElement|el)\(\s*['"`]form['"`]/g,
    view: 'bare',
    fix: 'Forms can\'t be submitted. Use inputs and a type="button" button, and handle Enter yourself.',
  },
  {
    name: 'requestSubmit',
    pattern: /\.\s*(?:requestSubmit|submit)\s*\(/g,
    view: 'code',
    fix: "Forms can't be submitted. Call your own function instead.",
  },
  { name: 'alert', pattern: call('alert'), view: 'code', fix: DIALOG, own: 'alert' },
  { name: 'confirm', pattern: call('confirm'), view: 'code', fix: DIALOG, own: 'confirm' },
  { name: 'prompt', pattern: call('prompt'), view: 'code', fix: DIALOG, own: 'prompt' },
  {
    name: 'window.open',
    pattern: new RegExp(`${WINDOW}open\\s*\\(`, 'g'),
    view: 'code',
    fix: 'Use vellwyn.ui.openUrl after a click.',
  },
  {
    name: 'a remote address in src or href',
    pattern: /(?:\bsrc|\bhref)\s*=\s*\\?["'`](?:https?:)?\/\/|\bsrc\s*:\s*["'`](?:https?:)?\/\//g,
    view: 'bare',
    fix: REMOTE,
  },
  {
    name: '@import of a remote file',
    pattern: /@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\//g,
    view: 'bare',
    fix: REMOTE,
  },
  {
    name: 'url() of a remote file',
    pattern: /(?<![\w@])(?<!@import\s)url\(\s*["']?(?:https?:)?\/\//g,
    view: 'bare',
    fix: REMOTE,
  },
];

/** Whether the match at `at` declares a method, as in `fetch(url: string): Promise<x>`, rather than calling. */
function isDeclaration(code: string, at: number): boolean {
  if (!/(?:^|[{};,]|\basync|\bfunction)\s*$/.test(code.slice(0, at))) return false;
  let depth = 0;
  for (let i = code.indexOf('(', at); i >= 0 && i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return /^\s*[:{]/.test(code.slice(i + 1));
  }
  return false;
}

const USES: { permission: Permission; object: string; members: string }[] = [
  { permission: 'storage', object: 'storage', members: 'get|set|delete' },
  { permission: 'network', object: 'net', members: 'fetch' },
  { permission: 'database:pick', object: 'ui', members: 'pickDatabase' },
  { permission: 'database:pick', object: 'database', members: 'query|watch|unwatch' },
  { permission: 'documents', object: 'document', members: 'records|update|onChange|setPreview' },
  { permission: 'files', object: 'files', members: 'put|get' },
  { permission: 'secrets', object: 'secrets', members: 'status|request' },
];

const WRITE_METHOD = String.raw`["'\`](?:POST|PUT|PATCH|DELETE)["'\`]`;

/** A field that takes a password, in markup, in `el(...)` options or set from code. */
const PASSWORD_FIELD = /\btype\s*[=:]\s*\\?["'`]password\\?["'`]/gi;

/**
 * Text in the shapes services give their keys. Only shapes with a fixed start and a long tail: a false alarm here
 * teaches makers to ignore the real one.
 */
const KEY_TEXT = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${[
    'gh[pousr]_[A-Za-z0-9]{36,}',
    'github_pat_[A-Za-z0-9_]{60,}',
    'glpat-[A-Za-z0-9_-]{20,}',
    'sk-(?:proj-|ant-[a-z0-9]+-)?(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{32,}',
    '[sr]k_live_[A-Za-z0-9]{20,}',
    'xox[abprs]-[0-9]{8,}-[A-Za-z0-9-]{10,}',
    'AKIA[0-9A-Z]{16}(?![0-9A-Z])',
    'AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])',
    'eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}',
  ].join('|')})|-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  'g',
);

/** The settings scopes, writes and keys a file uses, which the `USES` patterns can't tell apart. */
function accessUses(
  views: { code: string; bare: string },
  manifest: PluginManifest | undefined,
  used: Set<Permission>,
): { permission: Permission; at: number; what: string }[] {
  const missing: { permission: Permission; at: number; what: string }[] = [];
  const use = (permission: Permission, at: number, what: string) => {
    used.add(permission);
    if (manifest && !manifest.permissions.includes(permission)) {
      missing.push({ permission, at, what });
    }
  };
  for (const match of views.code.matchAll(/\.\s*settings\s*\??\.\s*(get|set|canSet|onChange)\b/g)) {
    const after = views.bare.slice(match.index + match[0].length);
    const scope = /^\s*\(\s*["'`](personal|workspace)["'`]/.exec(after)?.[1];
    if (scope) use(`settings:${scope}` as Permission, match.index, `settings.${match[1]}`);
    else {
      // The scope is in a variable: either may be meant, so neither is reported.
      used.add('settings:personal');
      used.add('settings:workspace');
    }
  }
  if (/\bsecret\s*:/.test(views.code)) used.add('secrets');
  if (new RegExp(WRITE_METHOD).test(views.bare)) used.add('network:write');
  const sent = new RegExp(`\\bmethod\\s*:\\s*${WRITE_METHOD}`).exec(views.bare);
  if (sent && /\bnet\s*\??\.\s*fetch\b/.test(views.code)) {
    use('network:write', sent.index, 'net.fetch with a method that writes');
  }
  return missing;
}

/**
 * What makes a canvas component work badly without being refused. Read from the whole plugin: which file draws the
 * component isn't known.
 */
function componentWarnings(
  files: { file: string; source: string }[],
  manifest: PluginManifest,
): Problem[] {
  const problems: Problem[] = [];
  const only = !manifest.blocks && !manifest.documents && !manifest.pages;
  let fallback = false;
  for (const { file, source } of files) {
    const views = strip(source);
    const warn = (code: string, at: number, message: string, fix: string) =>
      problems.push({
        level: 'warning',
        code,
        file,
        line: source.slice(0, at).split('\n').length,
        message,
        fix,
      });
    // `setFallback(...)`, or the `fallback` option of `setData`.
    fallback ||= /\bsetFallback\b|\bfallback\s*:|[{,]\s*fallback\s*[,}]/.test(views.code);
    for (const match of views.code.matchAll(/\.\s*focus\s*\(/g)) {
      warn(
        'component-focus',
        match.index,
        'A component that takes the keyboard while nobody uses it is stopped.',
        'Remove focus(), or call it only in answer to a click or a key inside the component.',
      );
    }
    for (const match of views.bare.matchAll(/\bautofocus\b/gi)) {
      warn(
        'component-focus',
        match.index,
        'A component that takes the keyboard while nobody uses it is stopped.',
        'Remove autofocus.',
      );
    }
    // A canvas-only plugin has no other view that could call `mount`, which sets it too.
    const schemes = [...views.bare.matchAll(/(?<!prefers-)\bcolor-?scheme\b/gi)];
    if (only) {
      const mounted =
        /\bimport\s*\{[^{}]*\bmount\b[^{}]*\}\s*from\s*['"][^'"]*(?:sdk\/ui|shared)['"]/;
      const match = mounted.exec(views.bare);
      if (match) schemes.push(match);
    }
    for (const match of schemes) {
      warn(
        'component-color-scheme',
        match.index,
        'Setting color-scheme gives the component a solid background on the canvas.',
        'Remove it, and color the component with the theme. Use mountCanvas from sdk/canvas, not mount from sdk/ui.',
      );
    }
  }
  if (!fallback) {
    problems.push({
      level: 'warning',
      code: 'component-no-fallback',
      file: 'manifest.json',
      field: 'canvas',
      message: 'The plugin has a canvas component and never sets a fallback.',
      fix: 'Call vellwyn.block.setFallback({ text, svg }): it is what shows wherever the component does not run.',
    });
  }
  return problems;
}

export function scan(
  files: { file: string; source: string }[],
  manifest?: PluginManifest,
): Problem[] {
  const problems: Problem[] = [];
  const used = new Set<Permission>();
  const reported = new Set<Permission>();

  for (const { file, source } of files) {
    const views = strip(source);
    const lineAt = (at: number) => source.slice(0, at).split('\n').length;
    const error = (code: string, at: number, message: string, fix: string) =>
      problems.push({ level: 'error', code, file, line: lineAt(at), message, fix });

    for (const rule of RULES) {
      const declared =
        rule.own && new RegExp(`\\b(?:function|const|let|var)\\s+${rule.own}\\b`).test(views.code);
      for (const match of views[rule.view].matchAll(rule.pattern)) {
        if (declared || (rule.own && isDeclaration(views.code, match.index))) continue;
        error('blocked-call', match.index, `The sandbox blocks ${rule.name}.`, rule.fix);
      }
    }

    for (const { permission, object, members } of USES) {
      // `vellwyn.storage.get`, or `storage.get` after `const { storage } = vellwyn`.
      const taken = new RegExp(`\\{[^{}]*\\b${object}\\b[^{}]*\\}\\s*=\\s*vellwyn\\b`).test(
        views.code,
      );
      const before = taken ? String.raw`(?<!\bthis\.)\b` : String.raw`(?<!\bthis)\.\s*`;
      const pattern = new RegExp(`${before}${object}\\s*\\??\\.\\s*(?:${members})\\b`, 'g');
      for (const match of views.code.matchAll(pattern)) {
        used.add(permission);
        if (!manifest || manifest.permissions.includes(permission) || reported.has(permission))
          continue;
        reported.add(permission);
        error(
          'permission-missing',
          match.index,
          `The code uses ${match[0].replace(/^\./, '')} but the manifest lacks the "${permission}" permission.`,
          `Add "${permission}" to "permissions" in manifest.json.`,
        );
      }
    }

    for (const { permission, at, what } of accessUses(views, manifest, used)) {
      if (reported.has(permission)) continue;
      reported.add(permission);
      error(
        'permission-missing',
        at,
        `The code uses ${what} but the manifest lacks the "${permission}" permission.`,
        `Add "${permission}" to "permissions" in manifest.json.`,
      );
    }

    const warn = (code: string, at: number, message: string, fix: string) =>
      problems.push({ level: 'warning', code, file, line: lineAt(at), message, fix });
    for (const match of views.bare.matchAll(PASSWORD_FIELD)) {
      warn(
        'password-field',
        match.index,
        'A password field asks the person for a key inside your plugin.',
        'Declare the key in "secrets" and call vellwyn.secrets.request: Vellwyn asks, and your plugin never sees it.',
      );
    }
    // The whole source, comments too: it is published.
    for (const match of source.matchAll(KEY_TEXT)) {
      warn(
        'key-in-code',
        match.index,
        'This looks like a key. Anyone can read a plugin and its source.',
        'Remove it and revoke it at the service. People give Vellwyn their own key with vellwyn.secrets.request.',
      );
    }

    for (const match of views.code.matchAll(/\bnet\s*\??\.\s*fetch\s*\(\s*/g)) {
      const rest = views.bare.slice(match.index + match[0].length);
      // Only a host written out in full: it ends at a path, or the whole address is one literal.
      const literal = /^(["'`])(https?):\/\/([A-Za-z0-9.-]+)(?::\d+)?(?:[/?#]|\1\s*[,)])/.exec(
        rest,
      );
      if (!literal) continue;
      const [, , scheme, host = ''] = literal;
      if (scheme !== 'https') {
        error(
          'fetch-not-https',
          match.index,
          `net.fetch of an ${scheme} address is refused.`,
          'Use https.',
        );
      } else if (manifest && !manifest.network.includes(host.toLowerCase())) {
        error(
          'host-not-declared',
          match.index,
          `net.fetch goes to ${host}, which the manifest doesn't list.`,
          `Add "${host.toLowerCase()}" to "network" in manifest.json.`,
        );
      }
    }
  }

  if (manifest?.canvas) problems.push(...componentWarnings(files, manifest));

  // Without a preview a document is an empty card in lists, and search finds nothing in it.
  if (manifest?.documents && !files.some((f) => /\bsetPreview\b/.test(strip(f.source).code))) {
    problems.push({
      level: 'warning',
      code: 'no-preview',
      file: 'manifest.json',
      field: 'documents',
      message: 'The plugin has documents and never sets a preview.',
      fix: 'Call vellwyn.document.setPreview({ text, svg }) when the content changes.',
    });
  }

  for (const permission of manifest?.permissions ?? []) {
    // Menu pages need no call of their own.
    if (used.has(permission) || permission === 'pages') continue;
    problems.push({
      level: 'warning',
      code: 'permission-unused',
      file: 'manifest.json',
      field: 'permissions',
      message: `"${permission}" is declared, but the code doesn't seem to use it.`,
      fix: 'Remove it: people see every permission before they load a plugin.',
    });
  }
  return problems;
}
