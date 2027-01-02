/** Everything that needs no page, so `bun test` can check it. */
export interface Data {
  /** The length chosen, used while the timer isn't running. */
  minutes: number;
  /** When it ends, in milliseconds since 1970, or null while it isn't running. */
  endsAt: number | null;
}

export const MIN_MINUTES = 1;
export const MAX_MINUTES = 600;

/** The component's data may hold anything: an older version or another tool wrote it. */
export function read(data: unknown): Data {
  const { minutes, endsAt } = (data ?? {}) as Partial<Record<keyof Data, unknown>>;
  return {
    minutes: typeof minutes === 'number' && Number.isInteger(minutes) ? clamp(minutes) : 5,
    endsAt:
      typeof endsAt === 'number' && Number.isFinite(endsAt) && endsAt > 0 && endsAt < 8.64e15
        ? endsAt
        : null,
  };
}

const clamp = (minutes: number) => Math.min(Math.max(minutes, MIN_MINUTES), MAX_MINUTES);

export const longer = (data: Data, by: number): Data => ({
  ...data,
  minutes: clamp(data.minutes + by),
});

export const start = (data: Data, now: number): Data => ({
  ...data,
  endsAt: now + data.minutes * 60_000,
});

export const stop = (data: Data): Data => ({ ...data, endsAt: null });

/** Milliseconds to go: the whole length before a start, zero once over. */
export const left = (data: Data, now: number): number =>
  data.endsAt === null ? data.minutes * 60_000 : Math.max(data.endsAt - now, 0);

export function format(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = `${two(total % 60)}`;
  return hours ? `${hours}:${two(minutes)}:${rest}` : `${minutes}:${rest}`;
}

/** What shows wherever the component doesn't run. `until` is the end time written out, if it runs. */
export function fallback(data: Data, until: string | null): { text: string; svg: string } {
  const big = until ?? format(data.minutes * 60_000);
  const label = until ? 'Timer ends at' : 'Timer';
  const text = `${label} ${big}`.replace(/[<>&"']/g, '');
  const line = (y: number, size: number, value: string) =>
    `<text x="120" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="${size}" fill="#8b8b8b">${value.replace(/[<>&"']/g, '')}</text>`;
  return {
    text,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160"><rect x="1" y="1" width="238" height="158" rx="10" fill="none" stroke="#8b8b8b"/>${line(60, 16, label)}${line(108, 40, big)}</svg>`,
  };
}
