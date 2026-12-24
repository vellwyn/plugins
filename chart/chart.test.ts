import { describe, expect, test } from 'bun:test';
import type { DatabaseResult } from '../sdk/protocol';
import { clip } from '../sdk/ui';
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

test('cutting a label never leaves half an emoji', () => {
  expect(clip('abc🎉def', 5)).toBe('abc…');
  expect(clip('abc🎉def', 6)).toBe('abc🎉…');
  expect(clip('short', 5)).toBe('short');
});
