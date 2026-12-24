/** The chart as an SVG string: the frame shows it with theme colors, the fallback keeps it with fixed ones. */
import { clip, escapeXml } from '../../sdk/ui';
import type { Group, Kind } from './data';

export interface Colors {
  text: string;
  muted: string;
  grid: string;
  series: readonly string[];
}

const WIDTH = 480;

const text = (x: number, y: number, content: string, fill: string, extra = '') =>
  `<text x="${x}" y="${y}" fill="${escapeXml(fill)}"${extra}>${escapeXml(content)}</text>`;

const svg = (height: number, label: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="sans-serif" font-size="12" role="img" aria-label="${escapeXml(clip(label, 500))}">${body}</svg>`;

/** Every bar, point and slice carries its label and value as text: color alone says nothing. */
export function drawChart(
  kind: Kind,
  data: readonly Group[],
  total: number,
  colors: Colors,
  label: string,
): string {
  const color = (i: number) => colors.series[i % colors.series.length] as string;
  if (kind === 'number') {
    return svg(
      72,
      label,
      text(4, 52, String(total), colors.text, ' font-size="44" font-weight="600"'),
    );
  }
  if (!data.length) return svg(40, label, text(4, 24, 'No rows', colors.muted));
  const max = Math.max(...data.map((g) => Math.abs(g.value)), 1);
  if (kind === 'bar') {
    const body = data.map((g, i) => {
      const y = i * 24 + 4;
      const w = Math.max(1, Math.round((Math.abs(g.value) / max) * 290));
      return (
        text(4, y + 13, clip(g.label, 18), colors.text) +
        `<rect x="132" y="${y + 2}" width="${w}" height="14" rx="3" fill="${color(0)}"/>` +
        text(138 + w, y + 13, String(g.value), colors.muted)
      );
    });
    return svg(data.length * 24 + 8, label, body.join(''));
  }
  if (kind === 'line') {
    const step = data.length > 1 ? (WIDTH - 60) / (data.length - 1) : 0;
    const x = (i: number) => Math.round(data.length > 1 ? 30 + i * step : WIDTH / 2);
    const low = Math.min(0, ...data.map((g) => g.value));
    const high = Math.max(0, ...data.map((g) => g.value));
    const y = (v: number) => Math.round(150 - ((v - low) / (high - low || 1)) * 120);
    const every = Math.ceil(data.length / 6);
    const points = data.map((g, i) => `${x(i)},${y(g.value)}`).join(' ');
    const marks = data.map(
      (g, i) =>
        `<circle cx="${x(i)}" cy="${y(g.value)}" r="3" fill="${color(0)}"/>` +
        text(x(i), y(g.value) - 8, String(g.value), colors.muted, ' text-anchor="middle"') +
        (i % every === 0
          ? text(x(i), 174, clip(g.label, 10), colors.text, ' text-anchor="middle"')
          : ''),
    );
    return svg(
      184,
      label,
      `<path d="M10 ${y(0)}H${WIDTH - 10}" stroke="${escapeXml(colors.grid)}"/>` +
        `<polyline points="${points}" fill="none" stroke="${color(0)}" stroke-width="2"/>` +
        marks.join(''),
    );
  }
  const sum = data.reduce((a, g) => a + Math.max(0, g.value), 0) || 1;
  const circle = 2 * Math.PI * 60;
  let turned = 0;
  const slices = data.map((g, i) => {
    const length = (Math.max(0, g.value) / sum) * circle;
    // A hairline gap keeps neighbouring slices apart without relying on their colors.
    const slice = `<circle cx="80" cy="80" r="60" fill="none" stroke="${color(i)}" stroke-width="28" stroke-dasharray="${Math.max(0, length - 1.5).toFixed(2)} ${circle.toFixed(2)}" stroke-dashoffset="${(-turned).toFixed(2)}" transform="rotate(-90 80 80)"/>`;
    turned += length;
    return slice;
  });
  const legend = data.map((g, i) => {
    const y = i * 18 + 8;
    return (
      `<rect x="180" y="${y}" width="10" height="10" rx="2" fill="${color(i)}"/>` +
      text(
        196,
        y + 9,
        `${clip(g.label, 28)}: ${g.value} (${Math.round((Math.max(0, g.value) / sum) * 100)}%)`,
        colors.text,
      )
    );
  });
  return svg(Math.max(160, data.length * 18 + 12), label, slices.join('') + legend.join(''));
}
