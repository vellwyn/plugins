/** The GitHub card's logic, with no DOM. Everything from GitHub and from the cache is checked before it is used. */
import type { Vellwyn } from '../../../sdk/sdk';

export type Api = Pick<Vellwyn, 'net' | 'storage'>;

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
  | { kind: 'moved' | 'missing' | 'offline' | 'failed' }
  /** `until`: when GitHub takes requests again, in milliseconds, or null when it didn't say. */
  | { kind: 'rate'; until: number | null };

export interface Loaded {
  card: Card | null;
  problem: Problem | null;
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

export async function load(api: Api, link: Link, now = Date.now()): Promise<Loaded> {
  const key = `card:${link.kind}:${shortName(link)}`;
  const cached = await readCache(api, key);
  // The cache is only a saving: a full store must not break the card.
  const keep = (value: Cached) => api.storage.set(key, value).catch(() => {});
  if (cached && now >= cached.at && now - cached.at < CACHE_MS) {
    return { card: cached.card, problem: null };
  }
  const stale = (problem: Problem): Loaded => ({ card: cached?.card ?? null, problem });
  const headers: Record<string, string> = { accept: 'application/vnd.github+json' };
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
  if (status === 404 || status === 410) return { card: null, problem: { kind: 'missing' } };
  const limited =
    status === 429 ||
    (status === 403 &&
      (answer.headers['x-ratelimit-remaining'] === '0' || 'retry-after' in answer.headers));
  if (limited) return stale({ kind: 'rate', until: until(answer.headers, now) });
  if (status !== 200) return stale({ kind: 'failed' });
  let body: unknown;
  try {
    body = JSON.parse(answer.bodyText ?? '');
  } catch {
    return stale({ kind: 'failed' });
  }
  const card = fromGitHub(link, body);
  if (!card) return stale({ kind: 'failed' });
  await keep({ card, etag: text(answer.headers.etag, 200), at: now });
  return { card, problem: null };
}

/** The avatar as a `data:` URL, or null. No conditional headers: the image host refuses their preflight. */
export async function loadAvatar(api: Api, avatar: string): Promise<string | null> {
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
    if (data.length <= AVATAR_MAX) await api.storage.set(key, data).catch(() => {});
    return data;
  } catch {
    return null;
  }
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
    offline: "Can't reach GitHub. Try again when you're online.",
    failed: "GitHub didn't answer. Try again.",
  }[problem.kind];
}
