/**
 * The page of `bun run preview`: the app's own plugin host around the app's own frame, with controls instead of a
 * note. Only for trying a plugin; nothing here is part of one.
 */
import type { HostDocument } from '../sandbox/document-host';
import { HostError } from '../sandbox/errors';
import {
  type HostDatabases,
  type HostDocuments,
  type HostOptions,
  type HostSecrets,
  type HostStorage,
  PluginHost,
} from '../sandbox/host';
import { PluginLimiter } from '../sandbox/limiter';
import type { PluginManifest } from '../sandbox/manifest';
import { type PluginBlockAttrs, readPluginAttrs } from '../sandbox/plugin-block';
import type { HostSettings } from '../sandbox/settings-queue';
import { sniffBlobType } from '../sandbox/sniff';
import { guardSvg } from '../sandbox/svg-guard';
import type { AppShortcut, DocumentInfo, HostMessage, SettingsScope } from '../sdk/protocol';
import { DATABASES, type DatabaseChoice, sampleDatabases } from './preview-data';
import * as store from './preview-store';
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
  size: Size | null;
  answers: PreviewAnswer[];
  denyWrites: boolean;
}

/** One line of `--answers`: what a request gets instead of the service. */
export interface PreviewAnswer {
  url: string;
  /** GET when left out. */
  method?: string;
  /** Only for a request with (true) or without (false) the key. */
  withKey?: boolean;
  status?: number;
  headers?: Record<string, string>;
  /** Text is sent as it is, anything else as JSON. */
  body?: unknown;
}

/** What the preview puts where the app puts a person's key. The preview never asks for a real one. */
const FAKE_KEY = 'preview-fake-key';

export interface Size {
  width: number;
  height: number;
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

interface Choice {
  kind: 'block' | 'document' | 'page' | 'canvas';
  /** What `--block` names: the type, or the menu page's id. */
  key: string;
  /** What the plugin reads as `vellwyn.blockType`. */
  type: string;
  name: string;
  height: number;
  /** Canvas components: the width of `height`'s box, and the smallest one. */
  width?: number;
  min?: Size;
  /** It keeps records: a document, or a menu page with a shared document. */
  records: boolean;
}

/** What the app keeps in a document: the records, the preview and the list of its files. */
interface Doc {
  records: Map<string, string>;
  preview: { text: string; svg: string };
  grants: string;
  files: Map<string, string>;
}

type Change =
  | { set: [string, string][]; delete: string[] }
  | { preview: Doc['preview'] }
  | { grants: string }
  | { file: [string, string] };

const emptyDoc = (): Doc => ({
  records: new Map(),
  preview: { text: '', svg: '' },
  grants: '',
  files: new Map(),
});

function change(doc: Doc, next: Change): void {
  if ('set' in next) {
    for (const [key, json] of next.set) doc.records.set(key, json);
    for (const key of next.delete) doc.records.delete(key);
  } else if ('preview' in next) doc.preview = next.preview;
  else if ('grants' in next) doc.grants = next.grants;
  else doc.files.set(...next.file);
}

/** The app's shortcuts that win over a full page, as they are before the person changes them. */
function appShortcuts(): AppShortcut[] {
  const mac = navigator.platform.startsWith('Mac');
  const key = (name: string, code: string, alt = false): AppShortcut => ({
    name,
    code,
    alt,
    meta: mac,
    ctrl: !mac,
    shift: false,
  });
  return [
    key('palette', 'KeyK'),
    key('toggle-sidebar', 'Backslash'),
    key('nav-back', 'BracketLeft'),
    key('nav-forward', 'BracketRight'),
    ...Array.from({ length: 9 }, (_, i) => key(`pin-tabs:${i + 1}`, `Digit${i + 1}`, true)),
  ];
}

interface Window_ {
  frame: HTMLIFrameElement;
  host: PluginHost;
  ready: boolean;
  waiting: Map<number, LogEntry>;
}

/** The height of the app's bar of pinned tabs, over the bottom of a page. */
const PIN_BAR = 32;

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
  let changedAt = Date.now();
  let second = false;
  let pins = false;
  /** A canvas component takes the pointer and the keyboard only in use. */
  let use = false;
  const inElement = () => choice.kind === 'block' || choice.kind === 'canvas';
  const windows: Window_[] = [];
  const choices: Choice[] = [
    ...(manifest.blocks ?? []).map(
      (b): Choice => ({
        kind: 'block',
        key: b.type,
        records: false,
        type: b.type,
        name: b.name,
        height: b.defaultHeight,
      }),
    ),
    ...(manifest.documents ?? []).map(
      (d): Choice => ({
        kind: 'document',
        key: d.type,
        records: true,
        type: d.type,
        name: d.name,
        height: 560,
      }),
    ),
    ...(manifest.pages ?? []).map(
      (p): Choice => ({
        kind: 'page',
        key: p.id,
        records: p.document !== undefined,
        type: p.document ?? p.id,
        name: p.name,
        height: 560,
      }),
    ),
    ...(manifest.canvas ?? []).map(
      (c): Choice => ({
        kind: 'canvas',
        key: c.type,
        records: false,
        type: c.type,
        name: c.name,
        width: c.defaultWidth,
        height: c.defaultHeight,
        min: { width: c.minWidth, height: c.minHeight },
      }),
    ),
  ];
  let choice = (choices.find((c) => c.key === state.block) ?? choices[0]) as Choice;
  const subscribers = new Set<() => void>();
  let doc = emptyDoc();
  const docKey = () => `${prefix}:doc:${choice.type}`;
  const loadDoc = async () => {
    doc = (await store.get<Doc>(docKey())) ?? emptyDoc();
  };
  const channel = new BroadcastChannel(prefix);

  const attrsKey = () =>
    `${prefix}:${choice.kind === 'canvas' ? 'canvas' : 'block'}:${choice.type}`;
  const raw = (): Partial<PluginBlockAttrs> =>
    JSON.parse(localStorage.getItem(attrsKey()) ?? '{}') as Partial<PluginBlockAttrs>;
  const read = () => readPluginAttrs({ pluginId: manifest.id, blockType: choice.type, ...raw() });
  const save = (patch: Partial<PluginBlockAttrs>) =>
    localStorage.setItem(attrsKey(), JSON.stringify({ ...raw(), ...patch }));

  const announce = () => {
    for (const w of windows) w.host.documentChanged();
  };
  /** Keeps a change, shows it and tells the other window and tab. */
  const keepDoc = (next: Change) => {
    const key = docKey();
    change(doc, next);
    void store.put(key, doc);
    channel.postMessage({ key, next });
    changedAt = Date.now();
    show();
  };
  channel.onmessage = (event: MessageEvent) => {
    const { key, next } = event.data as { key: string; next: Change };
    if (key !== docKey()) return;
    change(doc, next);
    announce();
    show();
  };

  await loadDoc();
  if (state.data !== null && localStorage.getItem(`${prefix}:run`) !== state.run) {
    if (inElement()) save({ data: state.data, pluginVersion: manifest.version });
    else if (choice.records) {
      const records = Object.entries((JSON.parse(state.data) ?? {}) as Record<string, unknown>);
      doc.records = new Map(records.map(([key, value]) => [key, JSON.stringify(value)]));
      await store.put(docKey(), doc);
    }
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

  // Settings are in memory: they start empty and are gone on reload.
  const settingsValues: Record<SettingsScope, Map<string, unknown>> = {
    personal: new Map(),
    workspace: new Map(),
  };
  const settingsWatchers = new Set<(scope: SettingsScope) => void>();
  const settings: HostSettings = {
    get: async (scope) => new Map(settingsValues[scope]),
    mayWrite: (scope) => scope === 'personal' || !readOnly,
    ready: () => true,
    store: async (scope, changes) => {
      for (const [key, value] of changes) {
        if (value === null) settingsValues[scope].delete(key);
        else settingsValues[scope].set(key, value);
      }
      changedAt = Date.now();
      show();
      for (const changed of settingsWatchers) changed(scope);
    },
    watch: (listener) => {
      settingsWatchers.add(listener);
      return () => settingsWatchers.delete(listener);
    },
  };

  const keys = new Set<string>();
  const declared = (id: string) => manifest.secrets?.find((s) => s.id === id);
  const secrets: HostSecrets = {
    status: async (id) => (keys.has(id) ? 'set' : 'not-set'),
    request: (id, signal) =>
      new Promise((resolve) => {
        const dialog = $<HTMLDialogElement>('key');
        const done = () => {
          dialog.removeEventListener('close', done);
          signal.removeEventListener('abort', abort);
          if (dialog.returnValue !== 'save') return resolve('cancelled');
          keys.add(id);
          resolve('saved');
        };
        const abort = () => dialog.close('');
        $('key-text').textContent =
          `The app would ask for "${declared(id)?.name}", to send to ${declared(id)?.host}. The preview uses a pretend key: don't type a real one anywhere.`;
        dialog.returnValue = '';
        dialog.addEventListener('close', done);
        signal.addEventListener('abort', abort);
        dialog.showModal();
      }),
    apply: async (id) => {
      const found = declared(id);
      if (!found || !keys.has(id)) throw new HostError('SECRET_NEEDED', 'There is no key yet.');
      return {
        name: found.header,
        value: found.format.replace('{secret}', FAKE_KEY),
        key: FAKE_KEY,
      };
    },
  };

  /** A request with the key, or one that writes, never leaves the preview: `--answers` answers it. */
  const request = async (url: string, init: RequestInit): Promise<Response> => {
    const method = init.method ?? 'GET';
    const keyed = Object.values((init.headers ?? {}) as Record<string, string>).some((value) =>
      value.includes(FAKE_KEY),
    );
    const found = state.answers.find(
      (a) =>
        a.url === url &&
        (a.method ?? 'GET') === method &&
        (a.withKey === undefined || a.withKey === keyed),
    );
    if (!found && !keyed && method === 'GET') return fetch(url, init);
    if (!found) {
      $('toast').textContent =
        `No answer in --answers for ${method} ${url}${keyed ? ' with the key' : ''}. Nothing was sent.`;
    }
    const status = found ? (found.status ?? 200) : 501;
    const text = typeof found?.body === 'string';
    const body = text ? (found?.body as string) : JSON.stringify(found?.body ?? {});
    return new Response([204, 205, 304].includes(status) ? null : body, {
      status,
      headers: {
        'content-type': text ? 'text/plain' : 'application/json',
        ...found?.headers,
      },
    });
  };

  /** "Click to use": as in the app, a plugin that can write starts under a clear cover. */
  let used = false;
  const needsCover = () =>
    manifest.apiVersion >= 4 &&
    choice.kind !== 'canvas' &&
    manifest.permissions.some((p) => p === 'network:write' || p === 'settings:workspace');
  const drawCover = () => {
    document.getElementById('click-cover')?.remove();
    if (used || readOnly || !needsCover()) return;
    const cover = document.createElement('button');
    cover.type = 'button';
    cover.id = 'click-cover';
    cover.setAttribute('aria-label', 'Click to use');
    cover.title = 'Click to use';
    cover.addEventListener('click', () => {
      used = true;
      drawCover();
      windows[0]?.frame.focus();
      changedAt = Date.now();
    });
    $('frames').append(cover);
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

  const documentHost: HostDocument = {
    records: () => new Map(doc.records),
    // The app measures the document with its history, which the preview doesn't have.
    stateBytes: () => [...doc.records].reduce((sum, [k, v]) => sum + bytes(k) + bytes(v), 0),
    write: ({ set, delete: gone }) => {
      keepDoc({ set, delete: gone });
      // As in the app, every window hears of a write; the host that made it says nothing.
      queueMicrotask(announce);
    },
    setPreview: (preview) => keepDoc({ preview }),
    grants: () => doc.grants,
    setGrants: (grants) => keepDoc({ grants }),
    refused: (reason) => {
      $('toast').textContent =
        reason === 'history'
          ? 'The app would offer to duplicate the page: too much history.'
          : 'The app would say the page is full.';
    },
    files: {
      list: () => doc.files,
      read: async (hash) => (await store.get<Uint8Array>(`${prefix}:file:${hash}`)) ?? null,
      save: async (data, type) => {
        const copy = new Uint8Array(data);
        const digest = await crypto.subtle.digest('SHA-256', copy);
        const hash = Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('');
        await store.put(`${prefix}:file:${hash}`, copy);
        keepDoc({ file: [hash, type] });
        return hash;
      },
    },
  };

  // The plugin's own documents, kept in this browser. The app lists the pages of the workspace.
  const documentsKey = `${prefix}:documents`;
  const listed = () => JSON.parse(localStorage.getItem(documentsKey) ?? '[]') as DocumentInfo[];
  const documentsHost: HostDocuments = {
    list: () => listed().sort((a, b) => b.updatedAt - a.updatedAt),
    canCreate: () => !readOnly,
    create: (type, title) => {
      const id = crypto.randomUUID();
      const made = { id, type, title, updatedAt: Date.now() };
      localStorage.setItem(documentsKey, JSON.stringify([...listed(), made]));
      changedAt = Date.now();
      show();
      return id;
    },
    open: (id) => {
      const found = listed().find((d) => d.id === id);
      if (found) $('toast').textContent = `The app would open "${found.title}"`;
      return found !== undefined;
    },
  };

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
    const page = choice.records;
    const attrs = read();
    const records = Object.fromEntries([...doc.records].map(([k, v]) => [k, JSON.parse(v)]));
    // A menu page without a document keeps nothing in a page.
    const own = choice.kind === 'page' && !page;
    $('data-title').textContent = page
      ? 'Records of the document'
      : own
        ? 'Documents the plugin made'
        : choice.kind === 'canvas'
          ? 'Saved on the canvas'
          : 'Saved in the page';
    $('data').textContent = own
      ? JSON.stringify(listed(), null, 2)
      : page
        ? doc.records.size
          ? JSON.stringify(records, null, 2)
          : 'No records yet.'
        : attrs.data
          ? JSON.stringify(JSON.parse(attrs.data), null, 2)
          : 'Nothing saved yet.';
    $('stored').textContent = JSON.stringify(Object.fromEntries(values()), null, 2);
    const scoped = manifest.permissions.some((name) => name.startsWith('settings:'));
    $('settings-title').hidden = $('settings').hidden = !scoped;
    $('settings').textContent = JSON.stringify(
      {
        personal: Object.fromEntries(settingsValues.personal),
        workspace: Object.fromEntries(settingsValues.workspace),
      },
      null,
      2,
    );
    const text = page ? doc.preview.text : attrs.fallbackText;
    const svg = page ? doc.preview.svg : attrs.fallbackSvg;
    $('fallback-title').textContent = page
      ? 'Preview (search, lists and people without the plugin)'
      : 'Fallback (what people without the plugin see)';
    $('fallback-text').textContent = text || (page ? 'No preview yet.' : 'No fallback text yet.');
    const picture = $<HTMLImageElement>('fallback-picture');
    picture.hidden = !svg;
    picture.src = svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : '';
    const items = [
      ...errors.map((e) => `Error: ${e}`),
      ...violations.map((v) => `Blocked by the sandbox: ${v}`),
      ...log.map(
        (l) =>
          `${l.method} ${l.params}${l.ok === undefined ? '' : l.ok ? ' - ok' : ` - ${l.code}: ${l.message}`}`,
      ),
    ];
    $('log').replaceChildren(
      ...items.map((item) => Object.assign(document.createElement('li'), { textContent: item })),
    );
    ($('undo') as HTMLButtonElement).disabled = history.length === 0;
  }

  /** As in the app: a page ends above the pinned tabs, unless its plugin asks for the full height. */
  const pageHeight = () => choice.height - (pins && !manifest.fullHeight ? PIN_BAR : 0);

  function mountFrame(): void {
    const page = !inElement();
    const canvas = choice.kind === 'canvas';
    let loads = 0;
    const element = document.createElement('iframe');
    element.title = manifest.name;
    element.setAttribute('sandbox', 'allow-scripts');
    element.setAttribute('referrerpolicy', 'no-referrer');
    element.style.colorScheme = 'normal';
    element.style.height = canvas
      ? '100%'
      : `${page ? pageHeight() : (read().height ?? choice.height)}px`;
    if (canvas) element.tabIndex = -1;
    const options: HostOptions = {
      manifest,
      blockType: choice.type,
      frameWindow: () => element.contentWindow,
      post: (message: HostMessage) => {
        if (message.type === 'response') {
          const entry = self.waiting.get(message.id);
          self.waiting.delete(message.id);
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
      readOnly: () => readOnly,
      bottomInset: () => (pins ? PIN_BAR : 0),
      focused: () => document.activeElement === element,
      activated: () => navigator.userActivation.isActive,
      checkSvg: (svg, kind) => guardSvg(svg, document, kind).ok,
      sniff: sniffBlobType,
      saveFile: (name, data, type) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([new Uint8Array(data)]));
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
        $('opened').textContent = `The plugin saved ${name} (${type}, ${data.byteLength} bytes)`;
      },
      resize: (height) => {
        // A component is the size of its box, whatever it asks.
        if (canvas) return;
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
      leaveFocus: () => (canvas ? setUse(false) : $(page ? 'crumb' : 'stage').focus()),
      stopped: () => errors.push('The frame was started twice, so the app stops the plugin.'),
      databases: databaseHost,
      documents: documentsHost,
      storage,
      settings,
      secrets,
      fetch: request,
      used: () => used,
      writesOff: () => state.denyWrites,
      limiter,
      ...(page
        ? {
            view: choice.kind,
            ...(choice.records ? { document: documentHost } : {}),
            shortcuts: appShortcuts,
            shortcut: (name: string) => {
              $('toast').textContent = `The app takes this shortcut: ${name}`;
            },
          }
        : {
            ...(canvas ? { view: 'canvas' as const } : {}),
            block: {
              read,
              write: (patch, { history: keepUndo }) => {
                if (keepUndo) history.push(read().data);
                save(patch);
                show();
              },
            },
          }),
    };
    const self: Window_ = {
      frame: element,
      host: new PluginHost(options),
      ready: false,
      waiting: new Map(),
    };
    element.addEventListener('load', () => {
      loads += 1;
      if (loads > 1) {
        errors.push('The frame navigated away, so the app stops the plugin.');
        self.host.dispose();
        show();
      }
    });
    windows.push(self);
    // Set before it is added, or the empty frame's own load counts as the first one.
    element.src = '/plugin-frame.html';
    $('frames').append(element);
    if (canvas) {
      // As in the app, out of use the component takes no click.
      const cover = document.createElement('div');
      cover.id = 'cover';
      cover.title = 'Double-click to use';
      cover.addEventListener('dblclick', () => setUse(true));
      $('frames').append(cover);
    }
  }

  function setUse(on: boolean): void {
    use = on && choice.kind === 'canvas';
    ($('use') as HTMLInputElement).checked = use;
    for (const w of windows) {
      w.host.setInUse(use);
      if (choice.kind !== 'canvas') continue;
      w.frame.tabIndex = use ? 0 : -1;
      if (use) w.frame.focus();
      else if (document.activeElement === w.frame) w.frame.blur();
    }
    const cover = document.getElementById('cover');
    if (cover) cover.hidden = use;
    changedAt = Date.now();
  }

  function resizeBox(size: Size): void {
    const box = $('block').style;
    box.width = `${size.width}px`;
    box.height = `${size.height}px`;
  }

  /** Saves what waits and takes every frame away. */
  function unmount(): void {
    for (const w of windows) w.host.dispose();
    windows.length = 0;
    subscribers.clear();
    $('frames').replaceChildren();
  }

  function mount(): void {
    unmount();
    const page = !inElement();
    const canvas = choice.kind === 'canvas';
    use = false;
    ($('use') as HTMLInputElement).checked = false;
    $('use-field').hidden = !canvas;
    $('narrow-field').hidden = canvas;
    $('stage').classList.toggle('canvas', canvas);
    $('block').classList.toggle('canvas', canvas);
    if (canvas) {
      $('block').classList.remove('narrow');
      $('block').style.minWidth = `${choice.min?.width}px`;
      $('block').style.minHeight = `${choice.min?.height}px`;
      resizeBox(state.size ?? { width: choice.width ?? 0, height: choice.height });
    } else $('block').removeAttribute('style');
    $('block').classList.toggle('page', page);
    $('topbar').hidden = !page;
    $('crumb').textContent = choice.name;
    $('second-field').hidden = !page;
    $('pins-field').hidden = !page;
    $('pin-bar').hidden = !page || !pins;
    $('undo').hidden = page;
    $('change-row').hidden = !manifest.permissions?.includes('database:pick');
    mountFrame();
    if (page && second) mountFrame();
    used = false;
    drawCover();
    show();
  }

  addEventListener('message', (event: MessageEvent) => {
    const source = windows.find((w) => event.source === w.frame.contentWindow);
    if (!source) return;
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
    if (message.type === 'ready') source.ready = true;
    if (message.type === 'request' && typeof message.id === 'number') {
      const entry = {
        method: String(message.method),
        // A file's bytes by their number: written out they would take seconds.
        params: (
          JSON.stringify(message.params, (_, value) =>
            value instanceof Uint8Array ? `${value.byteLength} bytes` : value,
          ) ?? ''
        ).slice(0, 200),
      };
      source.waiting.set(message.id, entry);
      // `mount` from sdk/ui.ts asks for its height everywhere; on a full page the answer is no, and that is fine.
      if (inElement() || message.method !== 'ui.resize') note(entry);
    }
    source.host.handle(event);
  });
  addEventListener('blur', () => {
    windows.find((w) => document.activeElement === w.frame)?.host.frameFocused();
  });
  // What waits is saved before the page goes away, as in the app.
  addEventListener('pagehide', () => {
    for (const w of windows) w.host.saveNow();
  });

  const apply = (next: {
    mode?: 'light' | 'dark';
    readOnly?: boolean;
    narrow?: boolean;
    second?: boolean;
    pins?: boolean;
    use?: boolean;
    size?: Size;
    /** Hides the board, to see whether the component itself drew anything. */
    plain?: boolean;
  }) => {
    if (next.use !== undefined) setUse(next.use);
    if (next.size !== undefined) resizeBox(next.size);
    if (next.plain !== undefined) $('stage').classList.toggle('plain', next.plain);
    if (next.mode !== undefined && next.mode !== mode) {
      mode = next.mode;
      document.documentElement.classList.toggle('dark', mode === 'dark');
      for (const w of windows) w.host.themeChanged(THEMES[mode]);
    }
    if (next.readOnly !== undefined && next.readOnly !== readOnly) {
      readOnly = next.readOnly;
      for (const w of windows) w.host.readOnlyChanged();
      drawCover();
    }
    if (next.narrow !== undefined) $('block').classList.toggle('narrow', next.narrow);
    if (next.second !== undefined && next.second !== second) {
      second = next.second;
      mount();
    }
    if (next.pins !== undefined && next.pins !== pins) {
      pins = next.pins;
      const page = !inElement();
      $('pin-bar').hidden = !page || !pins;
      for (const w of windows) {
        if (page) w.frame.style.height = `${pageHeight()}px`;
        w.host.bottomInsetChanged();
      }
    }
    ($('second') as HTMLInputElement).checked = second;
    ($('pins') as HTMLInputElement).checked = pins;
    ($('dark') as HTMLInputElement).checked = mode === 'dark';
    ($('readonly') as HTMLInputElement).checked = readOnly;
    ($('narrow') as HTMLInputElement).checked = $('block').classList.contains('narrow');
    changedAt = Date.now();
  };

  const select = $<HTMLSelectElement>('type');
  select.replaceChildren(
    ...choices.map((c, i) => {
      const label =
        c.kind === 'block'
          ? c.name
          : `${c.name} (${{ page: 'menu page', document: 'document', canvas: 'canvas component' }[c.kind]})`;
      return new Option(label, String(i), false, c === choice);
    }),
  );
  $('type-field').hidden = choices.length < 2;
  select.addEventListener('change', async () => {
    unmount();
    choice = choices[Number(select.value)] as Choice;
    history.length = 0;
    await loadDoc();
    mount();
  });
  const checked = (id: string) => (event: Event) => {
    const on = (event.target as HTMLInputElement).checked;
    apply(
      id === 'dark'
        ? { mode: on ? 'dark' : 'light' }
        : id === 'readonly'
          ? { readOnly: on }
          : id === 'second'
            ? { second: on }
            : id === 'pins'
              ? { pins: on }
              : { narrow: on },
    );
  };
  for (const id of ['dark', 'readonly', 'narrow', 'second', 'pins']) {
    $(id).addEventListener('change', checked(id));
  }
  $('use').addEventListener('change', (event) =>
    setUse((event.target as HTMLInputElement).checked),
  );
  $('reset').addEventListener('click', async () => {
    // Disposed first: a host saves what waits when it goes.
    unmount();
    for (const key of Object.keys(localStorage)) {
      const element = key.startsWith(`${prefix}:block:`) || key.startsWith(`${prefix}:canvas:`);
      if (element || key === storageKey) localStorage.removeItem(key);
    }
    await store.removePrefix(`${prefix}:`);
    doc = emptyDoc();
    settingsValues.personal.clear();
    settingsValues.workspace.clear();
    keys.clear();
    history.length = 0;
    log.length = errors.length = violations.length = 0;
    mount();
  });
  $('undo').addEventListener('click', () => {
    const before = history.pop();
    if (before === undefined) return;
    save({ data: before });
    for (const w of windows) w.host.dataChanged();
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
        ready: windows.every((w) => w.ready),
        /** The sizes `--shot` takes a component's pictures at. */
        canvas:
          choice.kind === 'canvas'
            ? {
                base: state.size ?? { width: choice.width ?? 0, height: choice.height },
                small: choice.min,
                large: {
                  width: Math.min((choice.width ?? 0) * 2, 2000),
                  height: Math.min(choice.height * 2, 2000),
                },
              }
            : null,
        idle: Date.now() - changedAt,
        pending: windows.reduce((sum, w) => sum + w.waiting.size, 0),
        errors,
        violations,
        log,
        attrs: read(),
        records: Object.fromEntries(doc.records),
        preview: doc.preview,
      }),
    },
  });
  mount();

  setInterval(async () => {
    const version = await (await fetch('/version')).text().catch(() => '');
    if (version && version !== String(state.version)) location.reload();
  }, 1000);
}

void start();
