import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  type Api,
  CACHE_MS,
  fallbackText,
  fromGitHub,
  linkUrl,
  load,
  loadAvatar,
  parseLink,
  problemText,
} from './src/card';

type Answer = {
  status: number;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
};

/** Stands in for the app: answers requests in order and keeps what the card stores. */
function fakeHost(answers: (Answer | { throws: string })[]) {
  const store = new Map<string, string>();
  const requests: { url: string; headers: Record<string, string> | undefined }[] = [];
  const api = {
    net: {
      fetch: async (url: string, options?: { headers?: Record<string, string> }) => {
        requests.push({ url, headers: options?.headers });
        const next = answers.shift();
        if (!next) throw Object.assign(new Error('offline'), { code: 'BAD_REQUEST' });
        if ('throws' in next) throw Object.assign(new Error('failed'), { code: next.throws });
        return { headers: {}, ...next };
      },
    },
    storage: {
      get: async (key: string) => JSON.parse(store.get(key) ?? 'null'),
      set: async (key: string, value: unknown) => void store.set(key, JSON.stringify(value)),
      delete: async (key: string) => void store.delete(key),
    },
  } as Api;
  return { api, requests };
}

const link = parseLink('https://github.com/acme/app/issues/12');
if (!link) throw new Error('no link');
const issue = {
  title: 'It <b>breaks</b>',
  state: 'open',
  labels: [
    { name: 'bug', color: 'd73a4a' },
    { name: 'odd', color: 'red;background:url(x)' },
  ],
  user: { login: 'ana', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
  comments: 3,
  updated_at: '2027-01-01T00:00:00Z',
};
const ok = (etag = '"a"'): Answer => ({
  status: 200,
  headers: { etag, 'content-type': 'application/json' },
  bodyText: JSON.stringify(issue),
});

describe('links', () => {
  test('accepts issues, pull requests and repositories only', () => {
    expect(parseLink('https://www.github.com/acme/app/pull/3/?tab=x#top')).toEqual({
      owner: 'acme',
      repo: 'app',
      kind: 'pull',
      number: 3,
    });
    expect(parseLink(' https://github.com/acme/my.app/ ')?.kind).toBe('repo');
    for (const bad of [
      'http://github.com/acme/app',
      'https://github.com.evil.example/acme/app',
      'https://user@github.com/acme/app',
      'https://github.com:444/acme/app',
      'https://gist.github.com/acme/app',
      'https://github.com/acme',
      'https://github.com/acme/app/issues',
      'https://github.com/acme/app/commit/abc',
      'https://github.com/acme/app/issues/1/x',
      'https://github.com/acme/%2e%2e',
      'https://github.com/acme/a%2Fb',
      'javascript:alert(1)',
      42,
    ]) {
      expect(parseLink(bad)).toBeNull();
    }
    expect(linkUrl(link)).toBe('https://github.com/acme/app/issues/12');
  });
});

describe('loading', () => {
  test('reads a card and checks what GitHub sent', async () => {
    const host = fakeHost([ok()]);
    const { card, problem } = await load(host.api, link, 0);
    expect(problem).toBeNull();
    expect(card?.labels).toEqual([
      { name: 'bug', color: 'd73a4a' },
      { name: 'odd', color: '' },
    ]);
    expect(card?.avatar).toBe('https://avatars.githubusercontent.com/u/1?v=4&s=40');
    expect(fallbackText(link, card)).toBe('acme/app#12: It <b>breaks</b> (open)');
    expect(fromGitHub(link, { user: {} })).toBeNull();
    expect(
      fromGitHub(link, { ...issue, user: { avatar_url: 'https://evil.example/a.png' } })?.avatar,
    ).toBe('');
    expect(fromGitHub(link, { ...issue, pull_request: { merged_at: 'x' } })?.state).toBe('merged');
  });

  test('keeps the answer for ten minutes, then asks with the etag', async () => {
    const host = fakeHost([ok(), { status: 304 }]);
    await load(host.api, link, 0);
    await load(host.api, link, CACHE_MS - 1);
    expect(host.requests).toHaveLength(1);
    const again = await load(host.api, link, CACHE_MS);
    expect(host.requests[1]?.headers?.['if-none-match']).toBe('"a"');
    expect(again.card?.title).toBe(issue.title);
    // The 304 started the ten minutes again.
    await load(host.api, link, 2 * CACHE_MS - 1);
    expect(host.requests).toHaveLength(2);
  });

  test('keeps showing the cached card at the rate limit and offline', async () => {
    const limited = {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '3600' },
    };
    const host = fakeHost([ok(), limited]);
    await load(host.api, link, 0);
    const later = await load(host.api, link, CACHE_MS);
    expect(later.card?.title).toBe(issue.title);
    expect(later.problem).toEqual({ kind: 'rate', until: 3_600_000 });
    expect(problemText({ kind: 'rate', until: 3_600_000 }, 'en')).toContain('Try again after');
    const offline = await load(host.api, link, CACHE_MS);
    expect(offline.card?.title).toBe(issue.title);
    expect(offline.problem).toEqual({ kind: 'offline' });
  });

  test('tells a moved repository from a missing one', async () => {
    const moved = fakeHost([{ throws: 'BAD_REQUEST' }, { status: 200 }]);
    expect(await load(moved.api, link, 0)).toEqual({ card: null, problem: { kind: 'moved' } });
    expect(moved.requests[1]?.url).toBe('https://api.github.com/rate_limit');
    const missing = fakeHost([{ status: 404 }]);
    expect((await load(missing.api, link, 0)).problem).toEqual({ kind: 'missing' });
  });

  test('loads an avatar once, without conditional headers, and only as an image', async () => {
    const url = 'https://avatars.githubusercontent.com/u/1';
    const host = fakeHost([
      { status: 200, headers: { 'content-type': 'image/png' }, bodyBase64: 'AAAA' },
    ]);
    expect(await loadAvatar(host.api, url)).toBe('data:image/png;base64,AAAA');
    expect(await loadAvatar(host.api, url)).toBe('data:image/png;base64,AAAA');
    expect(host.requests).toEqual([{ url: `${url}?s=40`, headers: undefined }]);
    const svg = fakeHost([
      { status: 200, headers: { 'content-type': 'image/svg+xml' }, bodyBase64: 'AAAA' },
    ]);
    expect(await loadAvatar(svg.api, url)).toBeNull();
    expect(await loadAvatar(svg.api, 'https://evil.example/a.png')).toBeNull();
  });
});

test('the card never writes HTML', async () => {
  for (const file of ['src/card.ts', 'src/index.ts']) {
    const source = await Bun.file(join(import.meta.dir, file)).text();
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  }
});
