import { describe, expect, test } from 'bun:test';
import { fallback, format, left, longer, read, start, stop } from './src/logic';

describe('timer', () => {
  test('reads empty or broken data as five minutes, not running', () => {
    expect(read(null)).toEqual({ minutes: 5, endsAt: null });
    expect(read({ minutes: 'ten', endsAt: 'soon' })).toEqual({ minutes: 5, endsAt: null });
    expect(read({ minutes: 9999, endsAt: -1 })).toEqual({ minutes: 600, endsAt: null });
  });

  test('keeps the end time, and counts from it', () => {
    const running = start(read({ minutes: 2 }), 1000);
    expect(running.endsAt).toBe(121_000);
    expect(left(running, 61_000)).toBe(60_000);
    expect(left(running, 500_000)).toBe(0);
    expect(left(stop(running), 500_000)).toBe(120_000);
    expect(read(JSON.parse(JSON.stringify(running)))).toEqual(running);
  });

  test('stays within one minute and ten hours', () => {
    expect(longer(read({ minutes: 1 }), -1).minutes).toBe(1);
    expect(longer(read({ minutes: 600 }), 1).minutes).toBe(600);
  });

  test('writes the time to go', () => {
    expect(format(300_000)).toBe('5:00');
    expect(format(59_001)).toBe('1:00');
    expect(format(3_600_000)).toBe('1:00:00');
    expect(format(0)).toBe('0:00');
  });

  test('describes itself where it does not run', () => {
    expect(fallback(read({ minutes: 5 }), null).text).toBe('Timer 5:00');
    const running = fallback(read(null), '14:30 <b>');
    expect(running.text).toBe('Timer ends at 14:30 b');
    expect(running.svg).toStartWith('<svg');
    expect(running.svg).not.toContain('<b>');
  });
});
