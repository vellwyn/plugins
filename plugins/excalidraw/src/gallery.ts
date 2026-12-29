/** The "Drawings" menu page: every drawing of this plugin, newest first, and a button for a new one. */

import { el, mount } from '../../../sdk/ui';
import type { Vellwyn } from '../../../sdk/sdk';

type Drawing = Awaited<ReturnType<Vellwyn['documents']['list']>>[number];

const UNTITLED = 'Untitled';

export function gallery(vellwyn: Vellwyn): void {
  let drawings: Drawing[] | null = null;
  const status = el('p', { class: 'muted', role: 'status' });
  const fail = (error: unknown) => {
    status.textContent = error instanceof Error ? error.message : String(error);
  };

  const row = (drawing: Drawing) =>
    el(
      'li',
      {},
      el(
        'button',
        {
          type: 'button',
          class: 'drawing',
          click: () => {
            status.textContent = '';
            vellwyn.documents.open(drawing.id).catch(fail);
          },
        },
        el('span', {}, drawing.title || UNTITLED),
        el(
          'span',
          { class: 'muted' },
          new Date(drawing.updatedAt).toLocaleDateString(vellwyn.locale),
        ),
      ),
    );

  const make = async () => {
    status.textContent = '';
    const id = await vellwyn.documents.create('drawing', UNTITLED);
    await vellwyn.documents.open(id);
  };

  const styles = el(
    'style',
    {},
    'html,body{height:auto;overflow:visible}body{padding-bottom:var(--bottom-inset,0px)}' +
      'ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}' +
      '.drawing{display:flex;width:100%;justify-content:space-between;gap:12px;text-align:left;padding:8px 12px}' +
      '.drawing span:first-child{overflow-wrap:anywhere;min-width:0}[hidden]{display:none !important}',
  );
  // Built once: replacing a button while a click is on it (the click that focuses the frame reloads the list)
  // would lose the click.
  const actions = el(
    'div',
    { class: 'row' },
    el(
      'button',
      { type: 'button', class: 'primary', click: () => void make().catch(fail) },
      'New drawing',
    ),
  );
  const list = el('ul', {});
  const empty = el('p', { class: 'muted' }, 'Loading');
  let shown = '';
  const redraw = mount((root) => {
    if (!actions.isConnected) {
      document.head.append(styles);
      root.append(actions, status, list, empty);
    }
    actions.hidden = vellwyn.readOnly;
    list.hidden = !drawings?.length;
    empty.hidden = !!drawings?.length;
    empty.textContent = drawings ? 'No drawings yet.' : 'Loading';
    const next = JSON.stringify(drawings);
    if (next !== shown) {
      shown = next;
      list.replaceChildren(...(drawings ?? []).map(row));
    }
  });

  const load = () =>
    vellwyn.documents.list().then((found) => {
      drawings = found;
      redraw();
    }, fail);

  redraw();
  void load();
  // The list has no change event: read it again when the person comes back to it.
  window.addEventListener('focus', () => void load());
}
