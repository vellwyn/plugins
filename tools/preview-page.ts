/**
 * The page of `bun run preview`: the app's own plugin host around the app's own frame, with controls instead of a
 * note. Only for trying a plugin; nothing here is part of one.
 */
import { type HostDatabases, type HostStorage, PluginHost } from '../sandbox/host';
import { PluginLimiter } from '../sandbox/limiter';
import type { PluginManifest } from '../sandbox/manifest';
import { type PluginBlockAttrs, readPluginAttrs } from '../sandbox/plugin-block';
import { guardSvg } from '../sandbox/svg-guard';
import type { HostMessage } from '../sdk/protocol';
import { DATABASES, type DatabaseChoice, sampleDatabases } from './preview-data';
import { THEMES } from './preview-theme';

export interface PreviewState {
  version: number;
  /** New on each server start, so `--data` is applied once per start. */
  run: string;
  folder: string;
  manifest: PluginManifest;
  code: string;
  problems: string[];
  data: string | null;
  database: DatabaseChoice | null;
  block: string | null;
}

interface LogEntry {
  method: string;
  params: string;
  ok?: boolean;
  code?: string;
  message?: string;
}

/**
 * Added in front of the plugin's script: errors inside the frame can't be seen from outside it. The app's own
 * loader is not changed.
 */
const PROBE = `;(()=>{const say=(kind,message)=>parent.postMessage({type:'preview',kind,message},'*');
addEventListener('error',(e)=>say('error',e.message+(e.lineno?' (line '+e.lineno+', column '+e.colno+')':'')));
addEventListener('unhandledrejection',(e)=>{const r=e.reason;say('error','Unhandled rejection: '+(r&&r.message?(r.code?r.code+' ':'')+r.message:String(r)))});
document.addEventListener('securitypolicyviolation',(e)=>say('csp',e.effectiveDirective+' blocked '+(e.blockedURI||'inline code')))})();
`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function start(): Promise<void> {
  const state = (await (await fetch('/state.json')).json()) as PreviewState;
  const { manifest } = state;
  const prefix = `preview:${state.folder}:${manifest.id}`;
  const databases = sampleDatabases();
  const limiter = new PluginLimiter();
  const log: LogEntry[] = [];
  const errors: string[] = [];
  const violations: string[] = [];
  const history: string[] = [];
  let mode: 'light' | 'dark' = 'light';
  let readOnly = false;
  let ready = false;
  let changedAt = Date.now();
  let host: PluginHost | null = null;
  let frame: HTMLIFrameElement | null = null;
  let loads = 0;
  let blockType =
    manifest.blocks.find((b) => b.type === state.block)?.type ??
    (manifest.blocks[0]?.type as string);
  const subscribers = new Set<() => void>();

  const attrsKey = () => `${prefix}:block:${blockType}`;
  const raw = (): Partial<PluginBlockAttrs> =>
    JSON.parse(localStorage.getItem(attrsKey()) ?? '{}') as Partial<PluginBlockAttrs>;
  const read = () => readPluginAttrs({ pluginId: manifest.id, blockType, ...raw() });
  const save = (patch: Partial<PluginBlockAttrs>) =>
    localStorage.setItem(attrsKey(), JSON.stringify({ ...raw(), ...patch }));

  if (state.data !== null && localStorage.getItem(`${prefix}:run`) !== state.run) {
    save({ data: state.data, pluginVersion: manifest.version });
    localStorage.setItem(`${prefix}:run`, state.run);
  }

  const storageKey = `${prefix}:storage`;
  const values = () =>
    new Map<string, string>(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
  const keep = (map: Map<string, string>) => {
    localStorage.setItem(storageKey, JSON.stringify([...map]));
    show();
  };
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const storage: HostStorage = {
    get: async (key) => values().get(key),
    set: async (key, json) => keep(values().set(key, json)),
    delete: async (key) => {
      const map = values();
      map.delete(key);
      keep(map);
    },
    usedBytes: async (except) =>
      [...values()].reduce((sum, [k, v]) => (k === except ? sum : sum + bytes(k) + bytes(v)), 0),
  };

  const pick = (signal: AbortSignal) =>
    new Promise<{ databaseId: string; title: string } | null>((resolve) => {
      if (state.database) return resolve({ ...DATABASES[state.database] });
      const dialog = $<HTMLDialogElement>('picker');
      const done = () => {
        dialog.removeEventListener('close', done);
        signal.removeEventListener('abort', abort);
        const choice = DATABASES[dialog.returnValue as DatabaseChoice];
        resolve(choice ? { ...choice } : null);
      };
      const abort = () => dialog.close('');
      dialog.returnValue = '';
      dialog.addEventListener('close', done);
      signal.addEventListener('abort', abort);
      dialog.showModal();
    });

  const databaseHost: HostDatabases = {
    pick,
    state: async (id) => (databases[id] ? 'ok' : 'missing'),
    read: async (id, { limit }) => {
      const found = databases[id];
      if (!found) return { state: 'missing' };
      return {
        state: 'ok',
        properties: found.properties,
        rows: structuredClone(found.rows.slice(0, limit)),
      };
    },
    subscribe: (_id, onChange) => {
      subscribers.add(onChange);
      return () => subscribers.delete(onChange);
    },
  };

  const note = (entry: LogEntry) => {
    log.push(entry);
    changedAt = Date.now();
    show();
  };

  function show(): void {
    const attrs = read();
    $('data').textContent = attrs.data
      ? JSON.stringify(JSON.parse(attrs.data), null, 2)
      : 'Nothing saved yet.';
    $('stored').textContent = JSON.stringify(Object.fromEntries(values()), null, 2);
    $('fallback-text').textContent = attrs.fallbackText || 'No fallback text yet.';
    const picture = $<HTMLImageElement>('fallback-picture');
    picture.hidden = !attrs.fallbackSvg;
    picture.src = attrs.fallbackSvg
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(attrs.fallbackSvg)}`
      : '';
    const items = [
      ...errors.map((e) => `Error: ${e}`),
      ...violations.map((v) => `Blocked by the sandbox: ${v}`),
      ...log.map(
        (l) =>
          `${l.method} ${l.params}${l.ok === undefined ? '' : l.ok ? ' - ok' : ` - ${l.code}: ${l.message}`}`,
      ),
    ];
    $('log').replaceChildren(
      ...items.map((text) => Object.assign(document.createElement('li'), { textContent: text })),
    );
    ($('undo') as HTMLButtonElement).disabled = history.length === 0;
  }

  const waiting = new Map<number, LogEntry>();

  function mountFrame(): void {
    host?.dispose();
    host = null;
    subscribers.clear();
    loads = 0;
    ready = false;
    const element = document.createElement('iframe');
    element.title = manifest.name;
    element.setAttribute('sandbox', 'allow-scripts');
    element.setAttribute('referrerpolicy', 'no-referrer');
    element.style.colorScheme = 'normal';
    const fallbackHeight = manifest.blocks.find((b) => b.type === blockType)?.defaultHeight ?? 120;
    element.style.height = `${read().height ?? fallbackHeight}px`;
    element.addEventListener('load', () => {
      loads += 1;
      if (loads > 1) {
        errors.push('The frame navigated away, so the app stops the block.');
        host?.dispose();
        show();
      }
    });
    frame = element;
    host = new PluginHost({
      manifest,
      blockType,
      frameWindow: () => element.contentWindow,
      post: (message: HostMessage) => {
        if (message.type === 'response') {
          const entry = waiting.get(message.id);
          waiting.delete(message.id);
          if (entry) {
            entry.ok = message.ok;
            if (!message.ok) Object.assign(entry, message.error);
            changedAt = Date.now();
            show();
          }
        }
        element.contentWindow?.postMessage(message, '*');
      },
      init: () => ({ theme: THEMES[mode], locale: navigator.language, code: PROBE + state.code }),
      block: {
        read,
        write: (patch, { history: keepUndo }) => {
          if (keepUndo) history.push(read().data);
          save(patch);
          show();
        },
      },
      readOnly: () => readOnly,
      focused: () => document.activeElement === element,
      checkSvg: (svg) => guardSvg(svg).ok,
      resize: (height) => {
        element.style.height = `${height}px`;
        changedAt = Date.now();
      },
      toast: (message) => {
        $('toast').textContent = `${manifest.name}: ${message}`;
      },
      openUrl: (url) => {
        const link = document.createElement('a');
        Object.assign(link, { href: url, rel: 'noreferrer', target: '_blank' });
        link.textContent = `The plugin asked to open ${url}`;
        $('opened').replaceChildren(link);
      },
      leaveFocus: () => $('stage').focus(),
      stopped: () => errors.push('The frame was started twice, so the app stops the block.'),
      databases: databaseHost,
      storage,
      limiter,
    });
    // Set before it is added, or the empty frame's own load counts as the first one.
    element.src = '/plugin-frame.html';
    $('block').replaceChildren(element);
    show();
  }

  addEventListener('message', (event: MessageEvent) => {
    if (!frame || event.source !== frame.contentWindow) return;
    const message = event.data as {
      type?: string;
      kind?: string;
      message?: string;
      id?: number;
      method?: string;
      params?: unknown;
    } | null;
    if (!message || typeof message !== 'object') return;
    changedAt = Date.now();
    if (message.type === 'preview') {
      (message.kind === 'csp' ? violations : errors).push(String(message.message).slice(0, 500));
      show();
      return;
    }
    if (message.type === 'ready') ready = true;
    if (message.type === 'request' && typeof message.id === 'number') {
      const entry = {
        method: String(message.method),
        params: (JSON.stringify(message.params) ?? '').slice(0, 200),
      };
      waiting.set(message.id, entry);
      note(entry);
    }
    host?.handle(event);
  });
  addEventListener('blur', () => {
    if (document.activeElement === frame) host?.frameFocused();
  });

  const apply = (next: { mode?: 'light' | 'dark'; readOnly?: boolean; narrow?: boolean }) => {
    if (next.mode !== undefined && next.mode !== mode) {
      mode = next.mode;
      document.documentElement.classList.toggle('dark', mode === 'dark');
      host?.themeChanged(THEMES[mode]);
    }
    if (next.readOnly !== undefined && next.readOnly !== readOnly) {
      readOnly = next.readOnly;
      host?.readOnlyChanged();
    }
    if (next.narrow !== undefined) $('block').classList.toggle('narrow', next.narrow);
    ($('dark') as HTMLInputElement).checked = mode === 'dark';
    ($('readonly') as HTMLInputElement).checked = readOnly;
    ($('narrow') as HTMLInputElement).checked = $('block').classList.contains('narrow');
    changedAt = Date.now();
  };

  const select = $<HTMLSelectElement>('type');
  select.replaceChildren(
    ...manifest.blocks.map((b) => new Option(b.name, b.type, false, b.type === blockType)),
  );
  $('type-field').hidden = manifest.blocks.length < 2;
  select.addEventListener('change', () => {
    blockType = select.value;
    history.length = 0;
    mountFrame();
  });
  const checked = (id: string) => (event: Event) => {
    const on = (event.target as HTMLInputElement).checked;
    apply(
      id === 'dark'
        ? { mode: on ? 'dark' : 'light' }
        : id === 'readonly'
          ? { readOnly: on }
          : { narrow: on },
    );
  };
  for (const id of ['dark', 'readonly', 'narrow']) $(id).addEventListener('change', checked(id));
  $('reset').addEventListener('click', () => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(`${prefix}:block:`) || key === storageKey) localStorage.removeItem(key);
    }
    history.length = 0;
    log.length = errors.length = violations.length = 0;
    mountFrame();
  });
  $('undo').addEventListener('click', () => {
    const before = history.pop();
    if (before === undefined) return;
    save({ data: before });
    host?.dataChanged();
    show();
  });
  $('change-row').addEventListener('click', () => {
    const first = databases[DATABASES.sample.databaseId]?.rows[0];
    if (!first) return;
    const status = ['todo', 'doing', 'done'];
    first.values.status = status[(status.indexOf(String(first.values.status)) + 1) % 3];
    first.values.estimate = (Number(first.values.estimate) % 8) + 1;
    for (const changed of subscribers) changed();
  });
  $('title').textContent = `${manifest.name} (${state.folder})`;
  $('problems').textContent = state.problems.join('\n');

  Object.assign(window, {
    preview: {
      set: apply,
      report: () => ({
        ready,
        idle: Date.now() - changedAt,
        pending: waiting.size,
        errors,
        violations,
        log,
        attrs: read(),
      }),
    },
  });
  mountFrame();

  setInterval(async () => {
    const version = await (await fetch('/version')).text().catch(() => '');
    if (version && version !== String(state.version)) location.reload();
  }, 1000);
}

void start();
