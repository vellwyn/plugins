/**
 * `preview --shot`: drives an installed Chrome, Chromium or Edge over the DevTools protocol, with no window, and
 * saves pictures of the block.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

export type Step = { click: string } | { type: string; text: string };

export interface ShotResult {
  ok: boolean;
  pictures: string[];
  errors: string[];
  refused: string[];
  violations: string[];
  log: string[];
}

export function findBrowser(): string | null {
  const chosen = process.env.CHROME_PATH;
  if (chosen) return existsSync(chosen) ? chosen : null;
  if (process.platform === 'darwin') {
    const apps = [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Chromium.app/Contents/MacOS/Chromium',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
    const found = ['/Applications', join(homedir(), 'Applications')]
      .flatMap((dir) => apps.map((app) => join(dir, app)))
      .find((path) => existsSync(path));
    return found ?? null;
  }
  if (process.platform === 'win32') {
    const apps = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
    const found = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ]
      .flatMap((dir) => (dir ? apps.map((app) => join(dir, app)) : []))
      .find((path) => existsSync(path));
    return found ?? null;
  }
  for (const name of [
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'microsoft-edge',
    'microsoft-edge-stable',
  ]) {
    const found = Bun.which(name);
    if (found) return found;
  }
  return null;
}

// biome-ignore lint/suspicious/noExplicitAny: protocol answers are untyped JSON
type Answer = any;

/** `work`, or `late` after `ms`. The timer is cleared, so it can't keep the process running afterwards. */
async function within<T, L>(work: Promise<T>, ms: number, late: () => L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<L>((resolve, reject) => {
        timer = setTimeout(() => {
          try {
            resolve(late());
          } catch (error) {
            reject(error);
          }
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A DevTools connection: commands to the browser or one of its targets, and what it reports. */
async function connect(url: string, onEvent: (method: string, params: Answer) => void) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Can't talk to the browser."));
  });
  let id = 0;
  const waiting = new Map<number, { resolve(v: Answer): void; reject(e: Error): void }>();
  const fail = () => {
    for (const w of waiting.values()) w.reject(new Error('The browser closed.'));
    waiting.clear();
  };
  socket.onclose = fail;
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Answer;
    if (message.id === undefined) return onEvent(message.method, message.params);
    const entry = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) entry?.reject(new Error(message.error.message));
    else entry?.resolve(message.result);
  };
  return {
    send: (method: string, params: object = {}, sessionId?: string) =>
      new Promise<Answer>((resolve, reject) => {
        id += 1;
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    close: () => socket.close(),
  };
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Starts the browser with a fresh profile; `close` ends it and removes the profile, however we got there. The signals
 * are handled before either exists, so Ctrl+C while the browser starts leaves nothing behind.
 */
async function launch(path: string) {
  let closing: Promise<void> | null = null;
  const close = () => {
    closing ??= (async () => {
      process_.kill();
      const ended = process_.exited.then(() => true);
      if (!(await within(ended, 3000, () => false))) process_.kill(9);
      await process_.exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      for (const signal of SIGNALS) process.off(signal, stop);
    })();
    return closing;
  };
  const stop = () => void close().then(() => process.exit(130));
  for (const signal of SIGNALS) process.on(signal, stop);
  const profile = mkdtempSync(join(tmpdir(), 'vellwyn-preview-'));
  let process_: Bun.Subprocess<'ignore', 'ignore', 'pipe'>;
  try {
    process_ = Bun.spawn(
      [
        path,
        '--headless=new',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-extensions',
        '--disable-sync',
        '--disable-breakpad',
        '--password-store=basic',
        '--use-mock-keychain',
        '--hide-scrollbars',
        '--force-color-profile=srgb',
        'about:blank',
      ],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
    );
  } catch {
    await rm(profile, { recursive: true, force: true });
    throw new Error(
      `Can't start ${path}. CHROME_PATH must be the program itself, on macOS the file in Contents/MacOS inside the app.`,
    );
  }
  try {
    const reader = process_.stderr.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const listening = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`The browser didn't start.\n${text.slice(-600)}`);
        text += decoder.decode(value, { stream: true });
        const found = /DevTools listening on (ws:\/\/\S+)/.exec(text);
        if (found?.[1]) return found[1];
      }
    })();
    const url = await within(listening, 20_000, (): never => {
      throw new Error("The browser didn't answer within 20 seconds.");
    });
    // Keep reading, or a chatty browser stops when the pipe is full.
    void (async () => {
      while (!(await reader.read()).done);
    })().catch(() => {});
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Whether every pixel of an 8-bit PNG from the browser is the same: nothing was drawn. */
export function isBlank(png: Uint8Array): boolean {
  const buffer = Buffer.from(png);
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const size = buffer[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let at = 8; at < buffer.length; ) {
    const length = buffer.readUInt32BE(at);
    if (buffer.toString('ascii', at + 4, at + 8) === 'IDAT') {
      data.push(buffer.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * size;
  let previous = new Uint8Array(stride);
  const first: number[] = [];
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const line = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = line[x - size] ?? 0;
      const b = previous[x] ?? 0;
      const c = previous[x - size] ?? 0;
      let predicted = [0, a, b, (a + b) >> 1][filter] ?? 0;
      if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + predicted) & 255;
      if (y === 0 && x < size) first.push(line[x] as number);
      if (line[x] !== first[x % size]) return false;
    }
    previous = line;
  }
  return true;
}

const TOTAL_TIMEOUT = 60_000;

export async function shoot(options: {
  browser: string;
  url: string;
  out: string;
  steps: Step[];
}): Promise<ShotResult> {
  const { url: socket, close } = await launch(options.browser);
  try {
    return await within(drive(socket, options), TOTAL_TIMEOUT, (): never => {
      throw new Error('The preview took too long.');
    });
  } finally {
    await close();
  }
}

async function drive(
  socket: string,
  options: { url: string; out: string; steps: Step[] },
): Promise<ShotResult> {
  /** The sandboxed frame runs apart from the page in most browsers, as a target of its own. */
  const frames: { session: string; url: string }[] = [];
  const browser = await connect(socket, (method, params) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
      frames.push({ session: params.sessionId, url: params.targetInfo.url });
    }
  });
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: page } = await browser.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
  await browser.send(
    'Target.setAutoAttach',
    { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
    page,
  );
  await browser.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 900, height: 1600, deviceScaleFactor: 1, mobile: false },
    page,
  );
  await browser.send('Page.enable', {}, page);
  await browser.send('Page.navigate', { url: options.url }, page);

  const evaluate = async (expression: string) => {
    const { result, exceptionDetails } = await browser.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      page,
    );
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    return result.value;
  };
  const report = () => evaluate('window.preview ? window.preview.report() : null');
  const until = async (test: (r: Answer) => boolean, limit: number) => {
    const end = Date.now() + limit;
    for (;;) {
      const current = await report();
      if (current && test(current)) return true;
      if (Date.now() > end) return false;
      await Bun.sleep(100);
    }
  };
  const settle = () => until((r) => r.pending === 0 && r.idle > 500, 5000);

  const ready = await until((r) => r.ready, 5000);
  const errors: string[] = [];
  if (!ready) errors.push('The frame never became ready.');
  await settle();

  type Size = { width: number; height: number };
  const canvas: { base: Size; small: Size; large: Size } | null = (await report())?.canvas ?? null;
  if (canvas) {
    const { width, height } = canvas.large;
    await browser.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: Math.max(900, width + 100),
        height: Math.max(1600, height + 600),
        deviceScaleFactor: 1,
        mobile: false,
      },
      page,
    );
    // Steps are for a person using it.
    if (options.steps.length) await evaluate('window.preview.set({use:true})');
  }

  /** Where to run code in the frame: its own session, or a separate world of the page's process. */
  const inside = async () => {
    const own = frames.at(-1);
    if (own) return { session: own.session, context: undefined as number | undefined };
    const { frameTree } = await browser.send('Page.getFrameTree', {}, page);
    const frameId = frameTree.childFrames?.[0]?.frame.id;
    if (!frameId) throw new Error('There is no frame.');
    const world = await browser.send('Page.createIsolatedWorld', { frameId }, page);
    return { session: page as string, context: world.executionContextId as number };
  };

  const interactive = ['button', 'textbox', 'combobox', 'checkbox', 'link', 'radio', 'Date'];
  const find = async (name: string) => {
    const end = Date.now() + 3000;
    for (;;) {
      const places = [await inside(), { session: page as string, context: undefined }];
      for (const place of places) {
        const { result } = await browser.send(
          'Runtime.evaluate',
          {
            expression: 'document.documentElement',
            ...(place.context ? { contextId: place.context } : {}),
          },
          place.session,
        );
        const { nodes } = await browser.send(
          'Accessibility.queryAXTree',
          { objectId: result.objectId, accessibleName: name },
          place.session,
        );
        const usable = (nodes as Answer[]).filter((n) => !n.ignored && n.backendDOMNodeId);
        const node =
          usable.find((n) => interactive.includes(n.role?.value)) ??
          usable.find((n) => n.role?.value !== 'StaticText') ??
          usable[0];
        if (!node) continue;
        const { object } = await browser.send(
          'DOM.resolveNode',
          {
            backendNodeId: node.backendDOMNodeId,
            ...(place.context ? { executionContextId: place.context } : {}),
          },
          place.session,
        );
        return { ...place, object: object.objectId as string, inFrame: place !== places[1] };
      }
      if (Date.now() > end) throw new Error(`Nothing is named "${name}".`);
      await Bun.sleep(200);
    }
  };
  const call = async (
    target: { session: string; object: string },
    declaration: string,
    value?: string,
  ) => {
    const { result } = await browser.send(
      'Runtime.callFunctionOn',
      {
        objectId: target.object,
        functionDeclaration: declaration,
        arguments: value === undefined ? [] : [{ value }],
        returnByValue: true,
      },
      target.session,
    );
    return result.value;
  };

  for (const step of options.steps) {
    try {
      if ('click' in step) {
        const target = await find(step.click);
        const at = await call(
          target,
          'function(){const e=this.nodeType===3?this.parentElement:this;e.scrollIntoView({block:"nearest"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}}',
        );
        const offset = target.inFrame
          ? await evaluate(
              '(()=>{const r=document.querySelector("iframe").getBoundingClientRect();return {x:r.x,y:r.y}})()',
            )
          : { x: 0, y: 0 };
        const point = { x: at.x + offset.x, y: at.y + offset.y };
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
          await browser.send(
            'Input.dispatchMouseEvent',
            {
              type,
              ...point,
              button: 'left',
              buttons: type === 'mousePressed' ? 1 : 0,
              clickCount: 1,
            },
            page,
          );
        }
      } else {
        const target = await find(step.type);
        const problem = await call(
          target,
          `function(v){
            this.focus();
            if (this.tagName === 'SELECT') {
              const o = [...this.options].find((o) => o.value === v || o.text.trim() === v);
              if (!o) return 'it has no option "' + v + '"';
              this.value = o.value;
            } else if (this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') {
              const type = this.tagName === 'INPUT' ? HTMLInputElement : HTMLTextAreaElement;
              Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(this, v);
              if (v && !this.value) return 'it does not take "' + v + '"';
            } else if (this.isContentEditable) this.textContent = v;
            else return 'it is not a field';
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return '';
          }`,
          step.text,
        );
        if (problem) throw new Error(`Can't type into "${step.type}": ${problem}.`);
      }
    } catch (error) {
      errors.push((error as Error).message);
      break;
    }
    await Bun.sleep(100);
    await settle();
  }

  if (canvas) await evaluate('window.preview.set({use:false})');
  await rm(options.out, { recursive: true, force: true });
  await mkdir(options.out, { recursive: true });
  const pictures: string[] = [];
  const capture = async (selector: string) => {
    const clip = await evaluate(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1}})()`,
    );
    const { data } = await browser.send(
      'Page.captureScreenshot',
      { format: 'png', clip, captureBeyondViewport: true },
      page,
    );
    return Buffer.from(data as string, 'base64');
  };
  type View = { mode: 'light' | 'dark'; readOnly: boolean; narrow?: boolean; size?: Size };
  const view = (mode: View['mode'], readOnly: boolean, rest: Partial<View>): View => ({
    mode,
    readOnly,
    ...rest,
  });
  const views: [string, View][] = canvas
    ? [
        ['light', view('light', false, { size: canvas.base })],
        ['dark', view('dark', false, { size: canvas.base })],
        ['small', view('light', false, { size: canvas.small })],
        ['large', view('light', false, { size: canvas.large })],
        ['read-only', view('light', true, { size: canvas.base })],
      ]
    : [
        ['light', view('light', false, { narrow: false })],
        ['dark', view('dark', false, { narrow: false })],
        ['narrow', view('light', false, { narrow: true })],
        ['read-only', view('light', true, { narrow: false })],
      ];
  for (const [name, wanted] of views) {
    // The width first: a plugin that is told of another change in the same moment measures the old width.
    const { readOnly, ...rest } = wanted;
    for (const change of [rest, { readOnly }]) {
      await evaluate(`window.preview.set(${JSON.stringify(change)})`);
      await Bun.sleep(150);
      await settle();
    }
    // The dots behind a see-through component would make an empty one look drawn.
    if (canvas) await evaluate('window.preview.set({plain:true})');
    if (isBlank(await capture('#block iframe'))) errors.push(`The ${name} picture is empty.`);
    if (canvas) await evaluate('window.preview.set({plain:false})');
    const file = join(options.out, `${name}.png`);
    await writeFile(file, await capture('#stage'));
    pictures.push(file);
  }

  const final = await report();
  browser.close();
  type Entry = { method: string; params: string; ok?: boolean; code?: string; message?: string };
  const line = (l: Entry) =>
    `${l.method} ${l.params}${l.ok === undefined ? '' : l.ok ? ' - ok' : ` - ${l.code}: ${l.message}`}`;
  const all = [...errors, ...(final.errors as string[])];
  return {
    ok: all.length === 0,
    pictures,
    errors: all,
    refused: (final.log as Entry[]).filter((l) => l.ok === false).map(line),
    violations: final.violations,
    log: (final.log as Entry[]).map(line),
  };
}
