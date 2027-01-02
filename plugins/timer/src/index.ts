import { mountCanvas } from '../../../sdk/canvas';
import { el } from '../../../sdk/ui';
import type { Vellwyn } from '../../../sdk/sdk';
import { type Data, fallback, format, left, longer, read, start, stop } from './logic';

declare const vellwyn: Vellwyn;

// The app doesn't send your own writes back, so the component keeps what it shows.
let data = read(vellwyn.data);
let problem = '';
let ticking: ReturnType<typeof setInterval> | undefined;

/** Saved on a click only: the countdown itself is worked out from the end time. */
async function save(next: Data): Promise<void> {
  const before = data;
  data = next;
  problem = '';
  redraw();
  const until =
    next.endsAt === null
      ? null
      : new Date(next.endsAt).toLocaleTimeString(vellwyn.locale, {
          hour: '2-digit',
          minute: '2-digit',
        });
  try {
    await vellwyn.block.setData(next, { fallback: fallback(next, until) });
  } catch (error) {
    // A request can be refused: the canvas is read-only, or full.
    data = before;
    problem = error instanceof Error ? error.message : 'Could not save.';
    redraw();
  }
}

const button = (label: string, name: string, click: () => void, main = false) =>
  el('button', { type: 'button', 'aria-label': name, class: main && 'primary', click }, label);

const time = el('div', { class: 'time', role: 'timer' });
const note = el('div', { class: 'note', role: 'status' });
const less = button('-', 'One minute less', () => void save(longer(data, -1)));
const more = button('+', 'One minute more', () => void save(longer(data, 1)));
const begin = button('Start', 'Start', () => void save(start(data, Date.now())), true);
const end = button('Stop', 'Stop', () => void save(stop(data)));
const card = el(
  'div',
  { class: 'card' },
  time,
  note,
  el('div', { class: 'row' }, less, begin, end, more),
);
const styles = el(
  'style',
  {},
  '.card{box-sizing:border-box;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;' +
    'background:var(--card);border:1px solid var(--border);border-radius:10px;padding:8px;overflow:hidden}' +
    '.time{font-size:clamp(22px,min(16vw,28vh),96px);font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums}' +
    '.note{color:var(--muted-foreground);font-size:12px;text-align:center}.note:empty{display:none}' +
    '.row{display:flex;gap:6px}[hidden]{display:none!important}',
);

function draw(root: HTMLElement): void {
  if (!card.isConnected) {
    document.head.append(styles);
    root.append(card);
  }
  const now = Date.now();
  const running = data.endsAt !== null;
  const over = running && left(data, now) === 0;
  time.textContent = format(left(data, now));
  note.textContent = problem || (over ? 'Time is up.' : '');
  less.hidden = more.hidden = begin.hidden = running || vellwyn.readOnly;
  end.hidden = !running || vellwyn.readOnly;
  end.textContent = over ? 'Reset' : 'Stop';
  end.setAttribute('aria-label', end.textContent);

  // The clock runs only while there is something to count.
  if (running && !over) ticking ??= setInterval(redraw, 250);
  else {
    clearInterval(ticking);
    ticking = undefined;
  }
}

const redraw = mountCanvas(draw);

// Undo, or a change from another person or device.
vellwyn.onData(() => {
  data = read(vellwyn.data);
  redraw();
});
redraw();
