import { describe, expect, test } from 'bun:test';
import { previewSvg, previewText, SVG_BYTES } from './src/preview';
import { type Element, elementsOf, fitted, RECORD_BYTES, Saved, type Scene } from './src/records';

const scene: Scene = { viewBackgroundColor: '#ffffff', gridModeEnabled: false };
const el = (id: string, version = 1, more: Record<string, unknown> = {}): Element => ({
  id,
  type: 'rectangle',
  version,
  versionNonce: version,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  index: id,
  ...more,
});
/** Stands in for Excalidraw's merge: the higher version wins. */
const reconcile = (local: Element[], remote: Element[]) => {
  const all = new Map(local.map((e) => [e.id, e]));
  for (const e of remote) if (e.version >= (all.get(e.id)?.version ?? 0)) all.set(e.id, e);
  return [...all.values()];
};

describe('records', () => {
  test('one record per element, only the changed ones written', () => {
    const saved = new Saved([el('a'), el('b')], scene);
    expect(saved.diff([el('a'), el('b')], scene)).toEqual({ set: {}, delete: [] });
    const next = saved.diff([el('a', 2), el('b', 2, { isDeleted: true }), el('c')], scene);
    expect(Object.keys(next.set).sort()).toEqual(['el:a', 'el:c']);
    expect(next.delete).toEqual(['el:b']);
  });

  test('background and grid are one record', () => {
    const saved = new Saved([], scene);
    const changed = { ...scene, gridModeEnabled: true };
    expect(saved.diff([], changed)).toEqual({ set: { scene: changed }, delete: [] });
  });

  test('a refused write is tried again', () => {
    const saved = new Saved([], scene);
    const first = saved.diff([el('a')], scene);
    saved.forget(first);
    expect(saved.diff([el('a')], scene)).toEqual(first);
  });

  test('records come back in drawing order, others are skipped', () => {
    const records = { 'el:b': el('b'), 'el:a': el('a'), 'el:x': 5, scene, 'file:f': {} };
    expect(elementsOf(records).map((e) => e.id)).toEqual(['a', 'b']);
  });

  test('a very long stroke fits one record', () => {
    const points = Array.from({ length: 40_000 }, (_, i) => [i, i]);
    const small = fitted(el('a', 1, { type: 'freedraw', points }));
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(RECORD_BYTES);
    expect((small.points as number[][]).at(-1)).toEqual([39_999, 39_999]);
  });
});

describe('merge', () => {
  test('takes the newer remote element and keeps the newer local one, to write it back', () => {
    const saved = new Saved([el('a'), el('b', 3)], scene);
    const local = [el('a'), el('b', 3)];
    const merged = saved.merge(
      { set: { 'el:a': el('a', 2), 'el:b': el('b', 2) }, delete: [] },
      local,
      reconcile,
    );
    expect(merged.map((e) => e.version)).toEqual([2, 3]);
    expect(Object.keys(saved.diff(merged, scene).set)).toEqual(['el:b']);
  });

  test('a remote deletion removes the element, unless it has an edit nobody has seen', () => {
    const saved = new Saved([el('a'), el('b')], scene);
    const merged = saved.merge(
      { set: {}, delete: ['el:a', 'el:b'] },
      [el('a'), el('b', 2)],
      reconcile,
    );
    expect(merged.map((e) => e.id)).toEqual(['b']);
    expect(Object.keys(saved.diff(merged, scene).set)).toEqual(['el:b']);
  });
});

describe('preview', () => {
  const many = (n: number, type: string, more: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_, i) =>
      el(`e${i}`, 1, { type, x: (i % 70) * 20, y: Math.floor(i / 70) * 20, ...more }),
    );
  const points = Array.from({ length: 500 }, (_, i) => [i, i % 7]);

  test.each([
    ['shapes', many(5000, 'rectangle')],
    ['strokes', many(500, 'freedraw', { points })],
    ['words', many(3000, 'text', { text: 'héllo <b> & "you" 漢字', fontSize: 20 })],
    ['all at once', many(10_000, 'diamond')],
  ])('%s stay under the limit and pass the app rule', (_, elements) => {
    const svg = previewSvg(elements, '#ffffff');
    expect(new TextEncoder().encode(svg).length).toBeLessThan(SVG_BYTES);
    expect(svg).toContain('</svg>');
    // The app's rule needs a DOM; this is what it refuses, as far as our shapes could produce it.
    expect(svg).not.toMatch(/<script|<foreignObject|<style|href=|style=| on[a-z]+=/);
  });

  test('a hostile color or word can not leave the picture', () => {
    const svg = previewSvg(
      [el('a', 1, { type: 'text', text: '</text><script>', strokeColor: 'url(https://x.test)' })],
      'red"/><script>',
    );
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('url(');
  });

  test('all the words go into the text', () => {
    const elements = [
      el('a', 1, { type: 'text', text: 'one' }),
      el('b', 1, { type: 'frame', name: 'two' }),
    ];
    expect(previewText(elements)).toBe('one\ntwo');
    expect(previewSvg([], '#fff')).toBe('');
  });
});
