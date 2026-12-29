/** Excalidraw's styles and fonts, from inside the bundle. Imported before Excalidraw registers its fonts. */
import css from '@excalidraw/excalidraw/index.css' with { type: 'text' };
import { fonts } from './fonts.macro' with { type: 'macro' };

const FONTS = JSON.parse(fonts()) as Record<string, string>;
const NativeFontFace = window.FontFace;

const inlined = (source: string): string => {
  const name = /([^/\s"'()]+\.woff2)/.exec(source)?.[1];
  const data = name ? FONTS[name] : undefined;
  return data ? `url(${data}) format("woff2")` : 'local("sans-serif")';
};

window.FontFace = class extends NativeFontFace {
  constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
    super(
      family,
      typeof source === 'string' && source.includes('.woff2') ? inlined(source) : source,
      descriptors,
    );
  }
};

const HIDDEN = [
  // No library, help links, embeds or Mermaid here.
  '.default-sidebar-trigger',
  '.help-icon',
  '[data-testid="toolbar-embeddable"]',
  '.context-menu [data-testid="copyAsPng"]',
  '.context-menu [data-testid="copyAsSvg"]',
  '.context-menu [data-testid="copyText"]',
];
// A closed frame can read the clipboard from the menu only in Firefox. Ctrl or Cmd V works everywhere.
if (!navigator.userAgent.includes('Firefox/')) HIDDEN.push('.context-menu [data-testid="paste"]');

const style = document.createElement('style');
style.textContent = `${(css as unknown as string).replace(
  /url\((["']?)\.\/fonts\/[^)]*?([^/"')]+\.woff2)\1\)/g,
  (match, _quote, name: string) => (FONTS[name] ? `url(${FONTS[name]})` : match),
)}
html,body,#root{height:100%;width:100%;margin:0;overflow:hidden}
html .excalidraw{--sab:calc(env(safe-area-inset-bottom,0px) + var(--bottom-inset,0px))}
html .excalidraw .App-menu_bottom{bottom:calc(1rem + var(--bottom-inset,0px))}
html .excalidraw:not(.excalidraw--mobile) .scroll-back-to-content{bottom:calc(30px + var(--bottom-inset,0px))}
html .excalidraw .Toast{bottom:calc(10px + var(--bottom-inset,0px))}
html .excalidraw .sidebar{bottom:var(--bottom-inset,0px)}
${HIDDEN.join(',')}{display:none!important}
.loading{position:fixed;inset:0;display:grid;place-items:center;z-index:10000;background:var(--island-bg-color,Canvas);font:14px system-ui,sans-serif}`;
document.head.append(style);
