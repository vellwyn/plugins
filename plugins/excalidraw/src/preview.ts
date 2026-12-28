/**
 * The picture and text of a drawing for places that don't run the plugin: flat shapes, no fonts, links or
 * pictures, always under the size limit.
 */
import type { Element } from './records';

export const SVG_BYTES = 100 * 1024;
export const TEXT_CHARS = 20_000;

export function previewText(elements: readonly Element[]): string {
  const parts: string[] = [];
  for (const element of elements) {
    if (element.isDeleted) continue;
    const text = element.type === 'frame' ? element.name : (element.originalText ?? element.text);
    if (typeof text === 'string' && text.trim()) parts.push(text.trim());
  }
  return parts.join('\n').slice(0, TEXT_CHARS);
}

const COLOR = /^(#[0-9a-fA-F]{3,8}|transparent|[a-zA-Z]{3,30}|rgba?\([0-9.,% ]{1,40}\))$/;
const color = (value: unknown, otherwise: string): string =>
  typeof value === 'string' && COLOR.test(value)
    ? value === 'transparent'
      ? 'none'
      : value
    : otherwise;
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
const escaped = (text: string): string =>
  // Control characters are not allowed in XML.
  text
    .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function points(element: Element): [number, number][] {
  if (!Array.isArray(element.points)) return [];
  return element.points.map((point) => [
    number(element.x) + number((point as number[])[0]),
    number(element.y) + number((point as number[])[1]),
  ]);
}

function box(element: Element): Box {
  const line = points(element);
  if (line.length === 0) {
    return {
      x: number(element.x),
      y: number(element.y),
      width: number(element.width),
      height: number(element.height),
    };
  }
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of line) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** `detail`: points kept per line (0 draws its box instead); `text`: whether words are drawn. */
function shape(element: Element, detail: number, text: boolean): string {
  const { x, y, width, height } = box(element);
  const paint = `stroke="${color(element.strokeColor, '#1e1e1e')}" fill="${color(element.backgroundColor, 'none')}"`;
  const turn = typeof element.angle === 'number' ? Math.round((element.angle * 180) / Math.PI) : 0;
  const turned = turn
    ? ` transform="rotate(${turn} ${(x + width / 2) | 0} ${(y + height / 2) | 0})"`
    : '';
  const rect = `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${paint}${turned}/>`;
  switch (element.type) {
    case 'ellipse':
      return `<ellipse cx="${(x + width / 2) | 0}" cy="${(y + height / 2) | 0}" rx="${(width / 2) | 0}" ry="${(height / 2) | 0}" ${paint}${turned}/>`;
    case 'diamond': {
      const [cx, cy] = [(x + width / 2) | 0, (y + height / 2) | 0];
      return `<path d="M${cx} ${y}L${x + width} ${cy}L${cx} ${y + height}L${x} ${cy}Z" ${paint}${turned}/>`;
    }
    case 'arrow':
    case 'line':
    case 'freedraw': {
      const line = points(element);
      if (detail === 0 || line.length < 2) return rect;
      const step = Math.max(1, Math.ceil(line.length / detail));
      const kept = line.filter((_, i) => i % step === 0 || i === line.length - 1);
      return `<path d="M${kept.map((p) => p.join(' ')).join('L')}" stroke="${color(element.strokeColor, '#1e1e1e')}" fill="none"${turned}/>`;
    }
    case 'text': {
      if (!text || typeof element.text !== 'string') {
        return `<rect x="${x}" y="${y}" width="${width}" height="${height}" stroke="none" fill="#d4d4d4"/>`;
      }
      const size = number(element.fontSize) || 20;
      return element.text
        .split('\n')
        .map(
          (row, i) =>
            `<text x="${x}" y="${Math.round(y + size * (i * 1.25 + 1))}" font-size="${size}" stroke="none" fill="${color(element.strokeColor, '#1e1e1e')}">${escaped(row)}</text>`,
        )
        .join('');
    }
    case 'image':
      return `<rect x="${x}" y="${y}" width="${width}" height="${height}" stroke="none" fill="#d4d4d4"/>`;
    default:
      return `<rect x="${x}" y="${y}" width="${width}" height="${height}" stroke="#9a9a9a" fill="none"${turned}/>`;
  }
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;

function wrap(body: string, frame: Box, background: string): string {
  const pad = Math.max(10, Math.round(Math.max(frame.width, frame.height) / 40));
  const [x, y] = [frame.x - pad, frame.y - pad];
  const [w, h] = [frame.width + pad * 2, frame.height + pad * 2];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" font-family="sans-serif" stroke-width="2"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color(background, '#ffffff')}"/>${body}</svg>`;
}

/** Simplifies, then drops detail, then the smallest elements, until the picture fits. */
export function previewSvg(elements: readonly Element[], background: string): string {
  const shown = elements.filter((element) => !element.isDeleted);
  if (shown.length === 0) return '';
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const element of shown) {
    const b = box(element);
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  const frame = { x: left, y: top, width: right - left, height: bottom - top };
  const fit = SVG_BYTES - 1000;
  for (const [detail, text] of [
    [200, true],
    [24, true],
    [6, false],
    [0, false],
  ] as const) {
    const parts: string[] = [];
    let total = 0;
    for (const element of shown) {
      const part = shape(element, detail, text);
      total += bytes(part);
      if (total > fit) break;
      parts.push(part);
    }
    if (parts.length === shown.length) return wrap(parts.join(''), frame, background);
  }
  // Too many even as plain shapes: the largest ones, still in drawing order.
  const area = (element: Element) => {
    const b = box(element);
    return Math.max(b.width, 1) * Math.max(b.height, 1);
  };
  const parts = new Map<Element, string>();
  let total = 0;
  for (const element of [...shown].sort((a, b) => area(b) - area(a))) {
    const part = shape(element, 0, false);
    total += bytes(part);
    if (total > fit) break;
    parts.set(element, part);
  }
  return wrap(shown.map((element) => parts.get(element) ?? '').join(''), frame, background);
}
