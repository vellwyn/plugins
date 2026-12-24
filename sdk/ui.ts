/** Small page and text helpers the plugins share. They use the public `vellwyn` object and nothing else. */
import type { Vellwyn } from './sdk';

declare const vellwyn: Vellwyn;

const CSS = `
body{font-size:14px;line-height:1.45;color:var(--foreground);font-family:var(--font)}
main{box-sizing:border-box;padding:12px;display:flex;flex-direction:column;gap:8px}
button,input,select{font:inherit;color:inherit;background:var(--card);border:1px solid var(--input);border-radius:6px;padding:4px 10px}
button{cursor:pointer}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
label{display:flex;flex-direction:column;gap:2px;color:var(--muted-foreground);font-size:12px}
label select,label input{color:var(--foreground);font-size:14px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end}
.muted{color:var(--muted-foreground);margin:0}
.big{font-size:28px;font-weight:600;margin:0;overflow-wrap:anywhere}
.top{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}
svg{display:block;max-width:100%}
`;

type Props = Record<string, string | boolean | ((event: Event) => void) | undefined>;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(name, value);
    else if (value !== undefined && value !== false) {
      node.setAttribute(name, value === true ? '' : value);
    }
  }
  node.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return node;
}

function applyTheme(): void {
  const { colors, font, mode } = vellwyn.theme;
  const style = document.documentElement.style;
  for (const [name, value] of Object.entries(colors)) style.setProperty(`--${name}`, value);
  style.setProperty('--font', font);
  style.colorScheme = mode;
}

/** Draws into one `<main>`, redraws on every change from the app and keeps the frame as tall as the content. */
export function mount(draw: (root: HTMLElement) => void): () => void {
  document.head.append(el('style', {}, CSS));
  const root = el('main');
  document.body.append(root);
  let height = 0;
  const redraw = () => {
    applyTheme();
    draw(root);
    const next = Math.ceil(root.getBoundingClientRect().height);
    if (next > 0 && next !== height) {
      height = next;
      void vellwyn.ui.resize(next).catch(() => {});
    }
  };
  vellwyn.onTheme(redraw);
  vellwyn.onReadOnly(redraw);
  return redraw;
}

export function escapeXml(text: string): string {
  const names: Record<string, string> = {
    '&': 'amp',
    '<': 'lt',
    '>': 'gt',
    '"': 'quot',
    "'": 'apos',
  };
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML refuses these
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
      .replace(/[&<>"']/g, (c) => `&${names[c]};`)
  );
}

/** Cuts between code points: half an emoji can't be put into a URL or an SVG. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}
