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
  pageText,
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
function fakeHost(answers: (Answer | { throws: string })[], key = 'not-set') {
  const store = new Map<string, string>();
  const requests: {
    url: string;
    headers: Record<string, string> | undefined;
    secret?: string;
  }[] = [];
  const api = {
    secrets: { status: async () => key },
    net: {
      fetch: async (
        url: string,
        options?: { headers?: Record<string, string>; secret?: string },
      ) => {
        requests.push({
          url,
          headers: options?.headers,
          ...(options?.secret ? { secret: options.secret } : {}),
        });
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
  } as unknown as Api;
  return { api, requests, store };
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
    expect((await load(missing.api, link, 0)).problem).toEqual({ kind: 'private' });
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

describe('a key', () => {
  const turnedAway = [
    { status: 401 },
    { status: 403 },
    { status: 404 },
    { status: 429, headers: {} },
  ];

  test('is never sent first, and not at all for an answer it can’t change', async () => {
    const open = fakeHost([ok()], 'set');
    await load(open.api, link, 0);
    expect(open.requests.map((r) => r.secret)).toEqual([undefined]);
    for (const status of [200, 410, 500]) {
      const host = fakeHost([{ status }, ok()], 'set');
      await load(host.api, link, 0);
      expect(host.requests.map((r) => r.secret)).toEqual([undefined]);
    }
  });

  test('is used after 401, 403, 404 and 429', async () => {
    for (const first of turnedAway) {
      const host = fakeHost([first, ok()], 'set');
      const loaded = await load(host.api, link, 0);
      expect(loaded.usedKey).toBe(true);
      expect(loaded.card?.title).toBe(issue.title);
      expect(host.requests.map((r) => r.secret)).toEqual([undefined, 'token']);
    }
  });

  test('keeps nothing of what came with it, also later and over a saved public title', async () => {
    const saved = 'acme/app#12: The old public title (open)';
    const host = fakeHost(
      [
        { status: 404 },
        ok(),
        { status: 200, headers: { 'content-type': 'image/png' }, bodyBase64: 'AAAA' },
        { status: 404 },
        ok(),
      ],
      'set',
    );
    const first = await load(host.api, link, 0);
    expect(await loadAvatar(host.api, first.card?.avatar ?? '', { keep: false })).toBe(
      'data:image/png;base64,AAAA',
    );
    const later = await load(host.api, link, 5 * CACHE_MS);
    expect(later.card?.title).toBe(issue.title);
    expect(host.store.size).toBe(0);
    for (const loaded of [first, later]) {
      expect(pageText(link, loaded, saved)).toBeNull();
      expect(pageText(link, loaded, 'acme/app#12')).toBeNull();
    }
    // Without the key the same card is written.
    expect(pageText(link, { card: first.card, problem: null }, saved)).toBe(
      'acme/app#12: It <b>breaks</b> (open)',
    );
  });

  test('says what happened without one, with a refused one and with one that sees nothing', async () => {
    const without = fakeHost([{ status: 404 }]);
    const noKey = await load(without.api, link, 0);
    expect(noKey.problem).toEqual({ kind: 'private' });
    expect(problemText({ kind: 'private' }, 'en')).toBe('This may be private.');
    // Where keys don't work there is nothing to offer.
    const off = fakeHost([{ status: 404 }], 'unavailable');
    expect((await load(off.api, link, 0)).problem).toEqual({ kind: 'missing' });

    const refused = fakeHost([{ status: 404 }, { status: 401 }], 'set');
    expect((await load(refused.api, link, 0)).problem).toEqual({ kind: 'refused' });
    for (const status of [403, 404]) {
      const unseen = fakeHost([{ status: 404 }, { status }], 'set');
      expect(await load(unseen.api, link, 0)).toEqual({ card: null, problem: { kind: 'unseen' } });
    }
    expect(problemText({ kind: 'unseen' }, 'en')).toBe("Not found, or your key can't see it.");
  });

  test('that went away leaves the answer without it', async () => {
    const host = fakeHost([{ status: 404 }, { throws: 'SECRET_NEEDED' }], 'set');
    expect((await load(host.api, link, 0)).problem).toEqual({ kind: 'private' });
  });

  test('is declared for GitHub’s API alone, and the card logs nothing', async () => {
    const manifest = await Bun.file(join(import.meta.dir, 'manifest.json')).json();
    expect(manifest.secrets).toMatchObject([
      { id: 'token', host: 'api.github.com', format: 'Bearer {secret}' },
    ]);
    for (const file of ['src/card.ts', 'src/index.ts']) {
      expect(await Bun.file(join(import.meta.dir, file)).text()).not.toContain('console.');
    }
  });
});

test('the card never writes HTML', async () => {
  for (const file of ['src/card.ts', 'src/index.ts']) {
    const source = await Bun.file(join(import.meta.dir, file)).text();
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  }
});
