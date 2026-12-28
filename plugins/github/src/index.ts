import { el, mount } from '../../../sdk/ui';
import type { Vellwyn } from '../../../sdk/sdk';
import {
  fallbackText,
  type Link,
  type Loaded,
  linkUrl,
  load,
  loadAvatar,
  parseLink,
  problemText,
  shortName,
} from './card';

declare const vellwyn: Vellwyn;

const CSS = `
.title{font-weight:600;margin:0;overflow-wrap:anywhere}
.grow{flex:1;min-width:0}
input[type=url]{width:100%;box-sizing:border-box}
.label{display:inline-flex;align-items:center;gap:4px;font-size:12px;border:1px solid var(--border);border-radius:999px;padding:0 8px}
.dot{width:8px;height:8px;border-radius:50%}
.avatar{width:20px;height:20px;border-radius:50%}
.meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
`;

function read(): { link: Link | null; seen: string } {
  const data = (vellwyn.data ?? {}) as Record<string, unknown>;
  return { link: parseLink(data.url), seen: typeof data.seen === 'string' ? data.seen : '' };
}

let state = read();
let loaded: Loaded | null = null;
let avatar: string | null = null;
let editing = false;
let invalid = false;
let asked = '';

/** Writes the link and the fallback together, and only when the fallback would change. */
function save(link: Link): void {
  const seen = fallbackText(link, loaded?.card ?? null);
  state = { link, seen };
  void vellwyn.block
    .setData({ url: linkUrl(link), seen }, { fallback: { text: seen } })
    .catch((error: Error) => void vellwyn.ui.toast(error.message).catch(() => {}));
}

async function refresh(): Promise<void> {
  const { link } = state;
  if (!link) return;
  const url = linkUrl(link);
  asked = url;
  const next = await load(vellwyn, link);
  // The link changed while this one was loading.
  if (asked !== url) return;
  loaded = next;
  if (next.card && !vellwyn.readOnly && fallbackText(link, next.card) !== state.seen) save(link);
  redraw();
  const image = next.card ? await loadAvatar(vellwyn, next.card.avatar) : null;
  if (asked !== url) return;
  avatar = image;
  redraw();
}

function show(link: Link): void {
  editing = false;
  loaded = null;
  avatar = null;
  save(link);
  redraw();
  void refresh();
}

function form(): HTMLElement[] {
  const input = el('input', {
    type: 'url',
    placeholder: 'https://github.com/owner/repo/issues/1',
    value: state.link ? linkUrl(state.link) : '',
    'aria-label': 'GitHub link',
  });
  const submit = () => {
    const link = parseLink(input.value);
    if (link) {
      invalid = false;
      return show(link);
    }
    invalid = true;
    redraw();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });
  // No `<form>`: the frame's sandbox refuses to submit one.
  const row = el(
    'div',
    { class: 'row' },
    el('div', { class: 'grow' }, input),
    el('button', { type: 'button', class: 'primary', click: submit }, 'Show'),
  );
  return invalid
    ? [
        row,
        el('p', { class: 'muted' }, 'Paste a link to a GitHub issue, pull request or repository.'),
      ]
    : [row];
}

const open = (link: Link) => () => {
  void vellwyn.ui.openUrl(linkUrl(link)).catch(() => {});
};

const STATE = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft', '': '' };

function card(link: Link): HTMLElement[] {
  const found = loaded?.card;
  const problem = loaded?.problem;
  const head = el(
    'div',
    { class: 'top' },
    el('p', { class: 'muted' }, shortName(link)),
    el(
      'div',
      { class: 'row' },
      el('button', { type: 'button', click: open(link) }, 'Open on GitHub'),
      problem && problem.kind !== 'moved' && problem.kind !== 'missing'
        ? el('button', { type: 'button', click: () => void refresh() }, 'Try again')
        : null,
      vellwyn.readOnly
        ? null
        : el(
            'button',
            {
              type: 'button',
              click: () => {
                editing = true;
                redraw();
              },
            },
            'Change link',
          ),
    ),
  );
  const out = [head];
  if (!loaded) out.push(el('p', { class: 'muted' }, 'Loading'));
  if (problem) out.push(el('p', { class: 'muted' }, problemText(problem, vellwyn.locale)));
  if (!found) return out;
  if (found.title) out.push(el('p', { class: 'title' }, found.title));
  if (found.labels.length) {
    out.push(
      el(
        'div',
        { class: 'meta' },
        ...found.labels.map(({ name, color }) => {
          const dot = color ? el('span', { class: 'dot' }) : null;
          if (dot) dot.style.background = `#${color}`;
          return el('span', { class: 'label' }, dot, name);
        }),
      ),
    );
  }
  const updated = new Date(found.updatedAt);
  const details = [
    STATE[found.state],
    found.author,
    found.comments === null
      ? ''
      : `${found.comments} ${found.comments === 1 ? 'comment' : 'comments'}`,
    Number.isNaN(updated.getTime())
      ? ''
      : `Updated ${new Intl.DateTimeFormat(vellwyn.locale, { dateStyle: 'medium' }).format(updated)}`,
  ].filter(Boolean);
  out.push(
    el(
      'div',
      { class: 'meta muted' },
      avatar ? el('img', { class: 'avatar', src: avatar, alt: '' }) : null,
      details.join(' · '),
    ),
  );
  return out;
}

const redraw = mount((root) => {
  const writable = !vellwyn.readOnly;
  const { link } = state;
  if (writable && (editing || !link)) return root.replaceChildren(...form());
  if (!link) return root.replaceChildren(el('p', { class: 'muted' }, 'No link set'));
  root.replaceChildren(...card(link));
});
document.head.append(el('style', {}, CSS));

vellwyn.onData(() => {
  const next = read();
  const changed = next.link ? linkUrl(next.link) !== asked : asked !== '';
  state = next;
  if (changed) {
    loaded = null;
    avatar = null;
    asked = '';
    void refresh();
  }
  redraw();
});
redraw();
void refresh();
