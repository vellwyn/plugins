import type { Vellwyn } from '../../../sdk/sdk';
import { clip, el, escapeXml, mount } from '../../../sdk/ui';

declare const vellwyn: Vellwyn;

interface Data {
  title: string;
  /** `2027-01-31` or a date and time. */
  target: string;
  mode: 'days' | 'clock';
}

const DAY = 86_400_000;
const DATE_ONLY = /^(\d{4})-(\d\d)-(\d\d)$/;

function read(): Data {
  const data = (vellwyn.data ?? {}) as Record<string, unknown>;
  const target = typeof data.target === 'string' ? data.target : '';
  return {
    title: typeof data.title === 'string' ? data.title : '',
    target: Number.isNaN(Date.parse(target)) ? '' : target,
    mode: data.mode === 'clock' ? 'clock' : 'days',
  };
}

/** A date alone means that day where the reader is, not midnight in UTC. */
function moment(target: string): Date {
  const day = DATE_ONLY.exec(target);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(target);
}

function daysLeft(target: string): number {
  if (!DATE_ONLY.test(target)) return Math.ceil((moment(target).getTime() - Date.now()) / DAY);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((moment(target).getTime() - today.getTime()) / DAY);
}

function sentence({ title, target }: Data): string {
  const days = daysLeft(target);
  const name = title || 'the date';
  if (days === 0) return `Today is ${name}`;
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
  return days > 0 ? `${count} until ${name}` : `${count} since ${name}`;
}

function clock({ title, target }: Data): string {
  let left = Math.max(0, Math.floor((moment(target).getTime() - Date.now()) / 1000));
  const part = (size: number) => {
    const n = Math.floor(left / size);
    left -= n * size;
    return String(n).padStart(2, '0');
  };
  return `${Number(part(86_400))}d ${part(3600)}h ${part(60)}m ${part(1)}s until ${title || 'the date'}`;
}

const date = (target: string) =>
  new Intl.DateTimeFormat(vellwyn.locale, {
    dateStyle: 'long',
    ...(DATE_ONLY.test(target) ? {} : { timeStyle: 'short' }),
  }).format(moment(target));

/** What a reader without the plugin sees. It names the date, so it stays true tomorrow. */
function fallback(data: Data) {
  const text = `Countdown to ${data.title || 'a date'}: ${date(data.target)}`;
  const { blue, gray } = vellwyn.palette;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="72" viewBox="0 0 360 72" font-family="sans-serif">' +
    `<text x="4" y="24" font-size="14" fill="${gray}">${escapeXml(clip(data.title || 'Countdown', 40))}</text>` +
    `<text x="4" y="56" font-size="24" font-weight="600" fill="${blue}">${escapeXml(date(data.target))}</text></svg>`;
  return { text, svg };
}

let editing = false;
/** The clock's text; only it changes each second. */
let ticking: { node: HTMLElement; data: Data } | null = null;

function save(data: Data): void {
  editing = false;
  local = data;
  redraw();
  void vellwyn.block.setData(data, { fallback: fallback(data) }).catch((error: Error) => {
    void vellwyn.ui.toast(error.message);
  });
}

let local = read();

function form(data: Data): HTMLElement {
  const title = el('input', { type: 'text', value: data.title, maxlength: '100' });
  const target = el('input', { type: 'date', value: data.target.slice(0, 10) });
  const mode = el(
    'select',
    {},
    el('option', { value: 'days', selected: data.mode === 'days' }, 'Days'),
    el('option', { value: 'clock', selected: data.mode === 'clock' }, 'Clock'),
  );
  const submit = () => {
    if (!target.value) return target.focus();
    // A time set elsewhere (an agent, an import) is kept while the day stays the same.
    const same = data.target.slice(0, 10) === target.value;
    save({
      title: title.value.trim(),
      target: same ? data.target : target.value,
      mode: mode.value === 'clock' ? 'clock' : 'days',
    });
  };
  const enter = (event: Event) => {
    const key = event as KeyboardEvent;
    // The Enter that ends a Japanese or Chinese word is the input method's.
    if (key.key === 'Enter' && !key.isComposing && key.keyCode !== 229) submit();
  };
  title.addEventListener('keydown', enter);
  target.addEventListener('keydown', enter);
  // No `<form>`: the frame's sandbox refuses to submit one.
  return el(
    'div',
    { class: 'row' },
    el('label', {}, 'Title', title),
    el('label', {}, 'Date', target),
    el('label', {}, 'Show', mode),
    el('button', { type: 'button', class: 'primary', click: submit }, 'Save'),
  );
}

const redraw = mount((root) => {
  ticking = null;
  const writable = !vellwyn.readOnly;
  if (writable && (editing || !local.target)) return root.replaceChildren(form(local));
  if (!local.target) return root.replaceChildren(el('p', { class: 'muted' }, 'No date set'));
  const output = el('p', { class: 'big' }, local.mode === 'clock' ? clock(local) : sentence(local));
  if (local.mode === 'clock') ticking = { node: output, data: local };
  const edit = writable
    ? el(
        'button',
        {
          type: 'button',
          click: () => {
            editing = true;
            redraw();
          },
        },
        'Edit',
      )
    : null;
  root.replaceChildren(
    el('div', { class: 'top' }, output, edit),
    el('p', { class: 'muted' }, date(local.target)),
  );
});

vellwyn.onData(() => {
  local = read();
  redraw();
});
setInterval(() => {
  if (ticking) ticking.node.textContent = clock(ticking.data);
}, 1000);
redraw();
