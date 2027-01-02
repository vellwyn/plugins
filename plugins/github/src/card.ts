/** The GitHub card's logic, with no DOM. Everything from GitHub and from the cache is checked before it is used. */
import type { Vellwyn } from '../../../sdk/sdk';

export type Api = Pick<Vellwyn, 'net' | 'storage' | 'secrets'>;

/** The manifest's id of the person's GitHub token. The card asks for it by this name and never sees it. */
export const KEY_ID = 'token';

export const CACHE_MS = 10 * 60 * 1000;
const AVATAR_HOST = 'avatars.githubusercontent.com';
const AVATAR_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const AVATAR_MAX = 30_000;

export interface Link {
  owner: string;
  repo: string;
  kind: 'repo' | 'issue' | 'pull';
  number: number | null;
}

export interface Card {
  title: string;
  state: 'open' | 'closed' | 'merged' | 'draft' | '';
  labels: { name: string; color: string }[];
  author: string;
  avatar: string;
  comments: number | null;
  updatedAt: string;
}

export type Problem =
  /**
   * `private`: not found without a key, and a key could be added. `refused`: GitHub doesn't accept the key.
   * `unseen`: not found with the key.
   */
  | { kind: 'moved' | 'missing' | 'private' | 'refused' | 'unseen' | 'offline' | 'failed' }
  /** `until`: when GitHub takes requests again, in milliseconds, or null when it didn't say. */
  | { kind: 'rate'; until: number | null };

export interface Loaded {
  card: Card | null;
  problem: Problem | null;
  /**
   * The card came with the person's key. It may be private, and the page is read by other people: it is shown and
   * nothing of it is kept, neither on the device nor in the page.
   */
  usedKey?: boolean;
}

/** Only github.com issue, pull request and repository links. */
export function parseLink(input: unknown): Link | null {
  if (typeof input !== 'string' || input.length > 500) return null;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
  const match =
    /^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})(?:\/(issues|pull)\/([1-9]\d{0,9}))?\/?$/.exec(
      url.pathname,
    );
  if (!match) return null;
  const [, owner = '', repo = '', type, number] = match;
  if (repo === '.' || repo === '..') return null;
  return {
    owner,
    repo,
    kind: type === 'pull' ? 'pull' : type ? 'issue' : 'repo',
    number: number ? Number(number) : null,
  };
}

/** Built from the checked parts, so it can only ever be a github.com address. */
export function linkUrl({ owner, repo, kind, number }: Link): string {
  const base = `https://github.com/${owner}/${repo}`;
  return kind === 'repo' ? base : `${base}/${kind === 'pull' ? 'pull' : 'issues'}/${number}`;
}

export const shortName = ({ owner, repo, number }: Link): string =>
  `${owner}/${repo}${number === null ? '' : `#${number}`}`;

function apiUrl({ owner, repo, kind, number }: Link): string {
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  return kind === 'repo' ? base : `${base}/${kind === 'pull' ? 'pulls' : 'issues'}/${number}`;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : '';
const amount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function avatarUrl(value: unknown): string {
  try {
    const url = new URL(text(value, 500));
    if (url.protocol !== 'https:' || url.hostname !== AVATAR_HOST || url.port) return '';
    url.searchParams.set('s', '40');
    return url.href;
  } catch {
    return '';
  }
}

function readLabels(value: unknown): Card['labels'] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 10).flatMap((item) => {
    const label = record(item);
    const name = text(label.name, 50);
    const color = text(label.color, 7);
    return name ? [{ name, color: /^[0-9a-f]{6}$/i.test(color) ? color : '' }] : [];
  });
}

const STATES = ['open', 'closed', 'merged', 'draft', ''] as const;

/** A card read back from storage. */
function readCard(value: unknown): Card | null {
  const card = record(value);
  if (typeof card.title !== 'string') return null;
  return {
    title: text(card.title, 300),
    state: STATES.find((s) => s === card.state) ?? '',
    labels: readLabels(card.labels),
    author: text(card.author, 60),
    avatar: avatarUrl(card.avatar),
    comments: amount(card.comments),
    updatedAt: text(card.updatedAt, 40),
  };
}

/** GitHub's answer for the link, or null when it isn't what was asked for. */
export function fromGitHub(link: Link, body: unknown): Card | null {
  const json = record(body);
  const repo = link.kind === 'repo';
  const title = repo ? text(json.description, 300) : text(json.title, 300);
  if (typeof (repo ? json.full_name : json.title) !== 'string') return null;
  const user = record(repo ? json.owner : json.user);
  const merged = json.merged === true || Boolean(record(json.pull_request).merged_at);
  const state = repo
    ? ''
    : merged
      ? 'merged'
      : json.state === 'closed'
        ? 'closed'
        : json.draft === true
          ? 'draft'
          : 'open';
  return {
    title,
    state,
    labels: readLabels(json.labels),
    author: text(user.login, 60),
    avatar: avatarUrl(user.avatar_url),
    comments: repo ? null : amount(json.comments),
    updatedAt: text(repo ? json.pushed_at : json.updated_at, 40),
  };
}

function until(headers: Record<string, string>, now: number): number | null {
  const wait = Number(headers['retry-after']);
  if (Number.isFinite(wait) && wait > 0) return now + wait * 1000;
  const reset = Number(headers['x-ratelimit-reset']);
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : null;
}

interface Cached {
  card: Card;
  etag: string;
  at: number;
}

async function readCache(api: Api, key: string): Promise<Cached | null> {
  const value = record(await api.storage.get(key).catch(() => null));
  const card = readCard(value.card);
  if (!card || typeof value.at !== 'number') return null;
  return { card, etag: text(value.etag, 200), at: value.at };
}

/** A renamed repository answers 301, which the app refuses to follow: the same failure as no network at all. */
async function whyFailed(api: Api, error: unknown): Promise<Problem> {
  const { code } = record(error);
  if (code === 'TIMEOUT') return { kind: 'offline' };
  if (code !== 'BAD_REQUEST') return { kind: 'failed' };
  try {
    // Asking for the limits is free: it doesn't count against them.
    await api.net.fetch('https://api.github.com/rate_limit');
    return { kind: 'moved' };
  } catch {
    return { kind: 'offline' };
  }
}

const limited = (status: number, headers: Record<string, string>): boolean =>
  status === 429 ||
  (status === 403 && (headers['x-ratelimit-remaining'] === '0' || 'retry-after' in headers));

function readAnswer(link: Link, bodyText: string | undefined): Card | null {
  try {
    return fromGitHub(link, JSON.parse(bodyText ?? ''));
  } catch {
    return null;
  }
}

/** The answers that a key may change. Everything else is the same with and without one. */
const KEY_HELPS = new Set([401, 403, 404, 429]);

/** The same request with the person's key. Only called after one without it was turned away. */
async function loadWithKey(
  api: Api,
  link: Link,
  headers: Record<string, string>,
  stale: (problem: Problem) => Loaded,
  now: number,
): Promise<Loaded | null> {
  let answer: Awaited<ReturnType<Api['net']['fetch']>>;
  try {
    answer = await api.net.fetch(apiUrl(link), { headers, secret: KEY_ID });
  } catch (error) {
    // The key went away in between: the answer without it stands.
    if (record(error).code === 'SECRET_NEEDED') return null;
    return stale(await whyFailed(api, error));
  }
  const { status } = answer;
  if (status === 401) return stale({ kind: 'refused' });
  if (limited(status, answer.headers)) {
    return stale({ kind: 'rate', until: until(answer.headers, now) });
  }
  // A 403 that is no rate limit: the token has no access to this repository.
  if (status === 403 || status === 404) return { card: null, problem: { kind: 'unseen' } };
  const card = status === 200 ? readAnswer(link, answer.bodyText) : null;
  return card ? { card, problem: null, usedKey: true } : stale({ kind: 'failed' });
}

export async function load(api: Api, link: Link, now = Date.now()): Promise<Loaded> {
  const key = `card:${link.kind}:${shortName(link)}`;
  const cached = await readCache(api, key);
  // The cache is only a saving: a full store must not break the card.
  const keep = (value: Cached) => api.storage.set(key, value).catch(() => {});
  if (cached && now >= cached.at && now - cached.at < CACHE_MS) {
    return { card: cached.card, problem: null };
  }
  const stale = (problem: Problem): Loaded => ({ card: cached?.card ?? null, problem });
  const accept = { accept: 'application/vnd.github+json' };
  const headers: Record<string, string> = { ...accept };
  // A `304` doesn't count against the hourly limit.
  if (cached?.etag) headers['if-none-match'] = cached.etag;
  let answer: Awaited<ReturnType<Api['net']['fetch']>>;
  try {
    answer = await api.net.fetch(apiUrl(link), { headers });
  } catch (error) {
    return stale(await whyFailed(api, error));
  }
  const { status } = answer;
  if (status === 304 && cached) {
    await keep({ ...cached, at: now });
    return { card: cached.card, problem: null };
  }
  let offerKey = false;
  if (KEY_HELPS.has(status)) {
    const have = await api.secrets.status(KEY_ID).catch(() => 'unavailable' as const);
    // Without `if-none-match`: the saved etag belongs to the public answer.
    const keyed = have === 'set' ? await loadWithKey(api, link, accept, stale, now) : null;
    if (keyed) return keyed;
    offerKey = have !== 'unavailable';
  }
  if (status === 404 || status === 410) {
    return { card: null, problem: { kind: status === 404 && offerKey ? 'private' : 'missing' } };
  }
  if (limited(status, answer.headers)) {
    return stale({ kind: 'rate', until: until(answer.headers, now) });
  }
  const card = status === 200 ? readAnswer(link, answer.bodyText) : null;
  if (!card) return stale({ kind: 'failed' });
  await keep({ card, etag: text(answer.headers.etag, 200), at: now });
  return { card, problem: null };
}

/**
 * The avatar as a `data:` URL, or null. No conditional headers: the image host refuses their preflight. With
 * `keep: false`, for a card that came with the key, the picture is not stored.
 */
export async function loadAvatar(
  api: Api,
  avatar: string,
  { keep = true }: { keep?: boolean } = {},
): Promise<string | null> {
  const url = avatarUrl(avatar);
  if (!url) return null;
  const key = `avatar:${url}`.slice(0, 200);
  const cached = await api.storage.get(key).catch(() => null);
  if (typeof cached === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(cached)) {
    return cached;
  }
  try {
    const answer = await api.net.fetch(url);
    const type = text(answer.headers['content-type'], 100).split(';')[0]?.trim() ?? '';
    const bytes = answer.bodyBase64 ?? '';
    if (answer.status !== 200 || !AVATAR_TYPES.test(type) || !bytes) return null;
    const data = `data:${type};base64,${bytes}`;
    if (keep && data.length <= AVATAR_MAX) await api.storage.set(key, data).catch(() => {});
    return data;
  } catch {
    return null;
  }
}

/**
 * The text to write into the page after a load, or null to leave the page as it is. Nothing is written after a load
 * with the key, so a title saved while the item was public stays.
 */
export function pageText(link: Link, loaded: Loaded, saved: string): string | null {
  if (!loaded.card || loaded.usedKey) return null;
  const next = fallbackText(link, loaded.card);
  return next === saved ? null : next;
}

/** What a reader without the plugin sees. */
export function fallbackText(link: Link, card: Card | null): string {
  if (!card) return shortName(link);
  const title = card.title.replace(/\s+/g, ' ').trim();
  const state = card.state ? ` (${card.state})` : '';
  return `${shortName(link)}${title ? `: ${title}` : ''}${state}`;
}

export function problemText(problem: Problem, locale: string): string {
  if (problem.kind === 'rate') {
    if (problem.until === null) return 'GitHub has had too many requests. Try again later.';
    const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(problem.until);
    return `GitHub has had too many requests. Try again after ${time}.`;
  }
  return {
    moved: 'This repository moved: open on GitHub',
    missing: "This repository or item isn't public or doesn't exist.",
    private: 'This may be private.',
    refused: 'GitHub refused your key.',
    unseen: "Not found, or your key can't see it.",
    offline: "Can't reach GitHub. Try again when you're online.",
    failed: "GitHub didn't answer. Try again.",
  }[problem.kind];
}
