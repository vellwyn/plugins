import {
  CaptureUpdateAction,
  Excalidraw,
  exportToBlob,
  MainMenu,
  reconcileElements,
  restoreElements,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import { Fragment, createElement as h, type ReactNode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Vellwyn } from '../../../sdk/sdk';
import { LICENSES } from './licenses';
import { previewSvg, previewText } from './preview';
import {
  asFile,
  asScene,
  type Changes,
  type Element,
  elementsOf,
  Saved,
  type Scene,
} from './records';

// biome-ignore lint/suspicious/noExplicitAny: Excalidraw's branded element and API types don't survive records.
type Any = any;

const SAVE_DELAY_MS = 250;
const PREVIEW_DELAY_MS = 1000;
const PICTURES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];

function bytesFromDataUrl(url: string): Uint8Array {
  const comma = url.indexOf(',');
  const body = url.slice(comma + 1);
  if (!url.slice(0, comma).endsWith(';base64'))
    return new TextEncoder().encode(decodeURIComponent(body));
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

const dataUrl = (bytes: Uint8Array, type: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as BlobPart], { type }));
  });

/** A picture of a type the app doesn't keep (SVG, BMP) is kept as PNG. */
async function asPng(url: string): Promise<string> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || 300;
  canvas.height = image.naturalHeight || 150;
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

interface AppProps {
  vellwyn: Vellwyn;
  excalidraw: Record<string, unknown>;
  menu: ReactNode;
}

function App({ vellwyn, excalidraw, menu }: AppProps) {
  const [theme, setTheme] = useState(vellwyn.theme.mode);
  const [readOnly, setReadOnly] = useState(vellwyn.readOnly);
  const [ready, setReady] = useState(false);
  useEffect(() => vellwyn.onTheme((payload) => setTheme(payload.theme.mode)), [vellwyn]);
  useEffect(() => vellwyn.onReadOnly((payload) => setReadOnly(payload.readOnly)), [vellwyn]);
  // Text measured with a fallback font is cut off: the drawing shows once the fonts are in.
  useEffect(() => {
    let tries = 0;
    const check = () => {
      const faces = [...document.fonts];
      if (!faces.some((face) => face.family.includes('Excalifont')) && tries++ < 100) {
        setTimeout(check, 20);
        return;
      }
      void Promise.allSettled(faces.map((face) => face.load())).then(() => setReady(true));
    };
    check();
  }, []);
  return h(
    Fragment,
    null,
    h(
      Excalidraw,
      {
        ...excalidraw,
        theme,
        viewModeEnabled: readOnly,
        aiEnabled: false,
        // Taking the keyboard when loaded would end what is being typed elsewhere, such as the page's name.
        autoFocus: false,
        handleKeyboardGlobally: true,
        validateEmbeddable: false,
        UIOptions: {
          canvasActions: {
            saveToActiveFile: false,
            export: false,
            saveAsImage: false,
            toggleTheme: false,
          },
        },
      },
      menu,
    ),
    ready ? null : h('div', { className: 'loading', role: 'status' }, 'Loading drawing…'),
  );
}

export function start(vellwyn: Vellwyn): void {
  Object.assign(globalThis, { __licenses__: LICENSES });
  const records = vellwyn.document.records as Record<string, unknown>;
  const initial = restoreElements(elementsOf(records) as Any, null) as unknown as Element[];
  const scene: Scene = {
    viewBackgroundColor: '#ffffff',
    gridModeEnabled: false,
    ...asScene(records.scene),
  };
  const saved = new Saved(initial, scene);
  /** Excalidraw file id -> whether the document has it. */
  const stored = new Set<string>();
  /** File records whose picture is still to be read. */
  const wanted = new Map<string, unknown>();
  let api: Any = null;
  let down = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let files = Promise.resolve();
  let warned = '';

  const warn = (message: string) => {
    if (message === warned) return;
    warned = message;
    api?.setToast({ message, closable: true, duration: 6000 });
  };

  const currentScene = (): Scene => {
    const state = api.getAppState();
    return {
      viewBackgroundColor: state.viewBackgroundColor,
      gridModeEnabled: state.gridModeEnabled === true,
    };
  };

  const preview = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const elements = api.getSceneElements() as Element[];
      vellwyn.document
        .setPreview({
          text: previewText(elements),
          svg: previewSvg(elements, currentScene().viewBackgroundColor),
        })
        .catch(() => {});
    }, PREVIEW_DELAY_MS);
  };

  /** Whether the app took the changes. */
  const write = async (changes: Changes): Promise<boolean> => {
    if (!changes.delete.length && !Object.keys(changes.set).length) return true;
    try {
      await vellwyn.document.update(changes);
      preview();
      return true;
    } catch (error) {
      saved.forget(changes);
      warn(`Not saved. ${error instanceof Error ? error.message : ''}`);
      return false;
    }
  };

  /** One picture at a time: the app takes two at once and sixty a minute. */
  const storePictures = () => {
    const used = new Set(
      (api.getSceneElements() as Element[]).map((element) => element.fileId as string | undefined),
    );
    for (const file of Object.values(api.getFiles()) as Any[]) {
      if (stored.has(file.id) || !used.has(file.id)) continue;
      stored.add(file.id);
      files = files.then(async () => {
        try {
          let url: string = file.dataURL;
          let type: string = file.mimeType;
          if (!PICTURES.includes(type)) {
            url = await asPng(url);
            type = 'image/png';
          }
          const ref = await vellwyn.files.put(bytesFromDataUrl(url), type);
          const kept = await write({ set: { [`file:${file.id}`]: { ref, type } }, delete: [] });
          // Refused: tried again with the next change, or the picture is gone after a reload.
          if (!kept) stored.delete(file.id);
        } catch (error) {
          stored.delete(file.id);
          warn(`A picture was not saved. ${error instanceof Error ? error.message : ''}`);
        }
      });
    }
  };

  const loadPictures = async () => {
    for (const [id, value] of wanted) {
      const record = asFile(value);
      if (!record) continue;
      const found = await vellwyn.files.get(record.ref).catch(() => null);
      // Not on this device yet: tried again with the next change.
      if (!found) continue;
      wanted.delete(id);
      api.addFiles([
        {
          id,
          mimeType: found.type,
          dataURL: await dataUrl(found.bytes, found.type),
          created: Date.now(),
        },
      ]);
    }
  };

  const want = (from: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(from)) {
      if (!key.startsWith('file:')) continue;
      stored.add(key.slice(5));
      wanted.set(key.slice(5), value);
    }
  };

  const save = () => {
    timer = undefined;
    // A drag or a stroke is saved once, when it ends.
    if (down || vellwyn.readOnly || !api || api.getAppState().isLoading) return;
    void write(saved.diff(api.getSceneElements(), currentScene()));
    storePictures();
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
  };

  addEventListener('pointerdown', () => (down = true), true);
  for (const end of ['pointerup', 'pointercancel', 'blur']) {
    addEventListener(
      end,
      () => {
        down = false;
        if (api) schedule();
      },
      true,
    );
  }
  addEventListener('pagehide', () => save());

  vellwyn.document.onChange((changes) => {
    want(changes.set);
    if (!api) return;
    const merged = saved.merge(
      changes,
      api.getSceneElementsIncludingDeleted() as Element[],
      (local, remote) =>
        reconcileElements(
          local as Any,
          restoreElements(remote as Any, null) as Any,
          api.getAppState(),
        ) as unknown as Element[],
    );
    api.updateScene({
      elements: merged,
      appState: asScene(changes.set.scene),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    void loadPictures();
    schedule();
  });

  const saveAs =
    (name: string, type: string, make: () => Promise<Uint8Array> | Uint8Array) => () => {
      Promise.resolve(make())
        .then((bytes) => vellwyn.ui.saveFile(name, bytes, type))
        // Said every time, not once as `warn` does: each is an answer to a click.
        .catch((error: unknown) =>
          api.setToast({
            message: `Not saved. ${error instanceof Error ? error.message : ''}`,
            closable: true,
            duration: 6000,
          }),
        );
    };

  const drawing = () => ({
    elements: api.getSceneElements(),
    appState: api.getAppState(),
    files: api.getFiles(),
  });

  const asExcalidraw = saveAs('drawing.excalidraw', 'excalidraw', () => {
    const { elements, appState, files: held } = drawing();
    return new TextEncoder().encode(serializeAsJSON(elements, appState, held, 'local'));
  });
  const asImage = saveAs('drawing.png', 'image/png', async () => {
    const blob = await exportToBlob({ ...drawing(), mimeType: 'image/png', exportPadding: 16 });
    return new Uint8Array(await blob.arrayBuffer());
  });

  const menu = () =>
    h(
      MainMenu,
      null,
      h(MainMenu.DefaultItems.LoadScene, null),
      h(MainMenu.Item, { onSelect: asExcalidraw } as Any, 'Save as .excalidraw'),
      h(MainMenu.Item, { onSelect: asImage } as Any, 'Export as PNG'),
      h(MainMenu.DefaultItems.SearchMenu, null),
      h(MainMenu.DefaultItems.ClearCanvas, null),
      h(MainMenu.Separator, null),
      h(MainMenu.DefaultItems.ChangeCanvasBackground, null),
    );

  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  createRoot(root).render(
    h(App, {
      vellwyn,
      menu: menu(),
      excalidraw: {
        initialData: { elements: initial as Any, appState: scene, scrollToContent: true },
        excalidrawAPI: (value: unknown) => {
          api = value;
          want(records);
          void loadPictures();
        },
        onChange: schedule,
        onLinkOpen: (element: Any, event: Event) => {
          event.preventDefault();
          if (!element.link) return;
          vellwyn.ui.openUrl(element.link).catch(() => warn('This link can not be opened.'));
        },
      },
    }),
  );
}
