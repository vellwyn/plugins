import { describe, expect, test } from 'bun:test';
import type { DatabaseResult } from '../../sdk/protocol';
import { clip } from '../../sdk/ui';
import { defaultGroup, groups, MAX_GROUPS, readConfig, summary } from './src/data';
import { drawChart } from './src/draw';

const result: DatabaseResult = {
  properties: [
    { id: 'p', name: 'Points', type: 'number' },
    {
      id: 's',
      name: 'Status',
      type: 'status',
      options: [
        { id: 'a', name: 'Done' },
        { id: 'b', name: 'In progress' },
      ],
    },
  ],
  rows: [
    { id: '1', title: 'x', values: { s: 'b', p: 2 } },
    { id: '2', title: 'y', values: { s: 'a', p: 4 } },
    { id: '3', title: 'z', values: { s: 'a', p: null } },
  ],
};
const config = readConfig({ databaseId: 'd', title: 'Tasks', groupBy: 's' });
if (!config) throw new Error('config');

describe('chart', () => {
  test('groups in option order and writes the summary', () => {
    expect(defaultGroup(result.properties)).toBe('s');
    expect(summary(result, config)).toBe('Tasks: Rows by Status: Done 2, In progress 1');
    expect(groups(result, { ...config, measure: { sum: 'p' } }).map((g) => g.value)).toEqual([
      4, 2,
    ]);
    expect(groups(result, { ...config, measure: { avg: 'p' } }).map((g) => g.value)).toEqual([
      4, 2,
    ]);
    expect(summary(result, { ...config, kind: 'number' })).toBe('Tasks: Rows 3');
  });

  test('refuses broken data and caps the groups', () => {
    expect(readConfig(null)).toBeNull();
    expect(readConfig({ databaseId: 'd', kind: 'pie', measure: { sum: 1 } })).toMatchObject({
      kind: 'bar',
      measure: 'count',
    });
    const many: DatabaseResult = {
      properties: [{ id: 't', name: 'T', type: 'text' }],
      rows: Array.from({ length: 50 }, (_, i) => ({
        id: String(i),
        title: '',
        values: { t: `v${i}` },
      })),
    };
    const out = groups(many, { ...config, groupBy: 't' });
    expect(out).toHaveLength(MAX_GROUPS);
    expect(out.at(-1)).toEqual({ label: 'Other', value: 31 });
  });

  test('escapes names in every kind of chart', () => {
    const colors = { text: '#000', muted: '#000', grid: '#000', series: ['#111'] };
    const data = [{ label: '<script>"&', value: 1 }];
    for (const kind of ['bar', 'line', 'donut', 'number'] as const) {
      const svg = drawChart(kind, data, 1, colors, '<script>"&');
      expect(svg).not.toContain('<script');
      expect(svg.startsWith('<svg xmlns=')).toBe(true);
    }
  });
});

/** What `drawChart` gave before it took a width. */
const FULL = {
  bar: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="56" viewBox="0 0 480 56" font-family="sans-serif" font-size="12" role="img" aria-label="Tasks"><text x="4" y="17" fill="#000">A rather long lab…</text><rect x="132" y="6" width="290" height="14" rx="3" fill="#111"/><text x="428" y="17" fill="#777">4</text><text x="4" y="41" fill="#000">Done</text><rect x="132" y="30" width="145" height="14" rx="3" fill="#111"/><text x="283" y="41" fill="#777">-2</text></svg>',
  line: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="184" viewBox="0 0 480 184" font-family="sans-serif" font-size="12" role="img" aria-label="Tasks"><path d="M10 110H470" stroke="#ccc"/><polyline points="30,30 450,150" fill="none" stroke="#111" stroke-width="2"/><circle cx="30" cy="30" r="3" fill="#111"/><text x="30" y="22" fill="#777" text-anchor="middle">4</text><text x="30" y="174" fill="#000" text-anchor="middle">A rather …</text><circle cx="450" cy="150" r="3" fill="#111"/><text x="450" y="142" fill="#777" text-anchor="middle">-2</text><text x="450" y="174" fill="#000" text-anchor="middle">Done</text></svg>',
  donut:
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160" viewBox="0 0 480 160" font-family="sans-serif" font-size="12" role="img" aria-label="Tasks"><circle cx="80" cy="80" r="60" fill="none" stroke="#111" stroke-width="28" stroke-dasharray="375.49 376.99" stroke-dashoffset="0.00" transform="rotate(-90 80 80)"/><circle cx="80" cy="80" r="60" fill="none" stroke="#222" stroke-width="28" stroke-dasharray="0.00 376.99" stroke-dashoffset="-376.99" transform="rotate(-90 80 80)"/><rect x="180" y="8" width="10" height="10" rx="2" fill="#111"/><text x="196" y="17" fill="#000">A rather long label that ge…: 4 (100%)</text><rect x="180" y="26" width="10" height="10" rx="2" fill="#222"/><text x="196" y="35" fill="#000">Done: -2 (0%)</text></svg>',
  number:
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="72" viewBox="0 0 480 72" font-family="sans-serif" font-size="12" role="img" aria-label="Tasks"><text x="4" y="52" fill="#000" font-size="44" font-weight="600">2</text></svg>',
} as const;

describe('chart widths', () => {
  const colors = { text: '#000', muted: '#777', grid: '#ccc', series: ['#111', '#222'] };
  const kinds = ['bar', 'line', 'donut', 'number'] as const;
  const long = 'A rather long label that gets cut off somewhere';

  test('the full width gives the same picture as before, and so does anything wider', () => {
    const data = [
      { label: long, value: 4 },
      { label: 'Done', value: -2 },
    ];
    for (const kind of kinds) {
      for (const width of [undefined, 480, 900]) {
        expect(drawChart(kind, data, 2, colors, 'Tasks', width)).toBe(FULL[kind]);
      }
    }
  });

  test('every kind stays inside a narrow picture with its text at 12 px', () => {
    for (const count of [1, MAX_GROUPS]) {
      const data = Array.from({ length: count }, (_, i) => ({
        label: long,
        value: i % 2 ? -1234 : 5678,
      }));
      for (const width of [220, 320, 480]) {
        for (const kind of kinds) {
          const svg = drawChart(kind, data, 4444, colors, 'Tasks', width);
          const height = Number(svg.match(/viewBox="0 0 \d+ (\d+)"/)?.[1]);
          expect(svg).toContain(`width="${width}" height="${height}" viewBox="0 0 ${width} `);
          expect(svg).toContain('font-size="12"');
          for (const [, x, y, w, h] of svg.matchAll(
            /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g,
          )) {
            expect(Number(x) + Number(w)).toBeLessThanOrEqual(width);
            expect(Number(y) + Number(h)).toBeLessThanOrEqual(height);
          }
          // There is no layout engine here: 6 px is a letter of 12 px sans-serif on average.
          for (const [, x, y, attributes, content = ''] of svg.matchAll(
            /<text x="(\d+)" y="(\d+)" fill="#\w+"([^>]*)>([^<]*)</g,
          )) {
            const length = content.length * (attributes?.includes('font-size="44"') ? 26 : 6);
            const left = Number(x) - (attributes?.includes('middle') ? length / 2 : 0);
            expect(left).toBeGreaterThanOrEqual(0);
            expect(left + length).toBeLessThanOrEqual(width);
            expect(Number(y)).toBeLessThanOrEqual(height);
          }
        }
      }
    }
  });

  test('a narrow donut has its legend below, and a narrow line fewer labels', () => {
    const data = Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, value: 1 }));
    const donut = drawChart('donut', data, 12, colors, 'Tasks', 320);
    expect(donut).toContain('<rect x="4" y="168"');
    expect(drawChart('donut', data, 12, colors, 'Tasks', 360)).toContain('<rect x="180" y="8"');
    const under = (width: number) =>
      drawChart('line', data, 12, colors, 'Tasks', width).match(/>L\d+</g)?.length;
    expect([under(220), under(320), under(480)]).toEqual([2, 4, 6]);
  });
});

test('cutting a label never leaves half an emoji', () => {
  expect(clip('abc🎉def', 5)).toBe('abc…');
  expect(clip('abc🎉def', 6)).toBe('abc🎉…');
  expect(clip('short', 5)).toBe('short');
});
