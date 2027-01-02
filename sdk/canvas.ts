/** What a canvas component draws with, in place of `mount`. It uses the public `vellwyn` object and nothing else. */
import type { Vellwyn } from './sdk';
import { el } from './ui';

declare const vellwyn: Vellwyn;

const CSS = `
html,body{height:100%;margin:0}
body{font-size:14px;line-height:1.45;color:var(--foreground);font-family:var(--font)}
main{box-sizing:border-box;height:100%}
button,input,select{font:inherit;color:inherit;background:var(--card);border:1px solid var(--input);border-radius:6px;padding:4px 10px}
button{cursor:pointer}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
`;

/**
 * Draws into one `<main>` that fills the component, and redraws when the theme, read-only or the size changes. The
 * frame is see-through: draw your own background.
 */
export function mountCanvas(draw: (root: HTMLElement) => void): () => void {
  document.head.append(el('style', {}, CSS));
  const root = el('main');
  document.body.append(root);
  const redraw = () => {
    const { colors, font } = vellwyn.theme;
    const style = document.documentElement.style;
    for (const [name, value] of Object.entries(colors)) style.setProperty(`--${name}`, value);
    style.setProperty('--font', font);
    // Never `colorScheme`: a see-through frame turns solid when its page sets one.
    draw(root);
  };
  vellwyn.onTheme(redraw);
  vellwyn.onReadOnly(redraw);
  addEventListener('resize', redraw);
  return redraw;
}
