/** `net.fetch`: a request without cookies to a host the manifest names, with a time and size cap. */
import { utf8Length } from './plugin-block';
import { bytesOf } from './document-host';
import { HostError } from './errors';
import { FETCH_METHODS, type FetchMethod, type FetchResult, REQUEST_HEADERS } from '../sdk/protocol';

export const FETCH_TIMEOUT_MS = 15_000;
export const FETCH_MAX_BYTES = 2 * 1024 * 1024;
export const FETCH_BODY_MAX_BYTES = 1024 * 1024;
const ALLOWED_HEADERS = new Set<string>(REQUEST_HEADERS);
const RESPONSE_HEADERS = [
  'content-type',
  'etag',
  'last-modified',
  'cache-control',
  // So a plugin can say when a rate limit ends.
  'retry-after',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
];
const TEXTUAL = /^(text\/|application\/(json|xml|javascript)\b|[^;]*\+(json|xml)\b)/i;

/** A key the app puts into a request. Only this file sees it; the host and the frame never do. */
export interface SecretHeader {
  name: string;
  /** The key in the manifest's format. */
  value: string;
  /** What the answer is searched for. */
  key: string;
}

/** The key as it is, as JSON escapes it and percent-encoded: what a service echoing it would most likely send. */
function echoForms(key: string): string[] {
  const json = JSON.stringify(key).slice(1, -1);
  const percent = encodeURIComponent(key);
  const strict = percent.replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const lower = (text: string) => text.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  return [
    ...new Set([
      key,
      json,
      json.replaceAll('/', '\\/'),
      percent,
      strict,
      lower(percent),
      lower(strict),
    ]),
  ];
}

function echoes(key: string, body: Uint8Array, headers: Record<string, string>): boolean {
  // One character per byte, and every form is ASCII.
  const text = new TextDecoder('latin1').decode(body);
  const forms = echoForms(key);
  return [text, ...Object.values(headers)].some((part) =>
    forms.some((form) => part.includes(form)),
  );
}

export function checkFetchUrl(value: unknown, hosts: readonly string[]): URL {
  if (typeof value !== 'string' || value.length > 2048) {
    throw new HostError('BAD_REQUEST', 'The address is missing or too long.');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HostError('BAD_REQUEST', 'The address is not a URL.');
  }
  // `port` is empty for the scheme's own port.
  if (url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new HostError('PERMISSION_DENIED', 'Only https on the default port, without a sign-in.');
  }
  if (!hosts.includes(url.hostname)) {
    throw new HostError('PERMISSION_DENIED', 'The plugin did not declare this host.');
  }
  return url;
}

/** Only the names in the list, spelled that way: a browser would upper-case some others by itself and not the rest. */
export function checkFetchMethod(value: unknown): FetchMethod {
  if (value === undefined) return 'GET';
  if (!FETCH_METHODS.includes(value as FetchMethod)) {
    throw new HostError('BAD_REQUEST', 'The method must be GET, POST, PUT, PATCH or DELETE.');
  }
  return value as FetchMethod;
}

export type FetchBody = string | Uint8Array<ArrayBuffer>;

/** Bytes are copied: what was checked is what gets sent, whatever the caller does with its array afterwards. */
export function checkFetchBody(method: FetchMethod, value: unknown): FetchBody | undefined {
  if (value === undefined) return;
  if (method === 'GET') throw new HostError('BAD_REQUEST', 'A GET has no body.');
  const tooLarge = () => new HostError('TOO_LARGE', 'The body is over 1 MB.');
  if (typeof value === 'string') {
    // The length first: it is never more than the bytes, and costs nothing.
    if (value.length > FETCH_BODY_MAX_BYTES || utf8Length(value) > FETCH_BODY_MAX_BYTES) {
      throw tooLarge();
    }
    return value;
  }
  const bytes = bytesOf(value, Number.POSITIVE_INFINITY);
  if (bytes.byteLength > FETCH_BODY_MAX_BYTES) throw tooLarge();
  return new Uint8Array(bytes);
}

/** `contentType` is for apiVersion 4. The names come back in lower case, each once. */
export function checkFetchHeaders(value: unknown, contentType: boolean): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HostError('BAD_REQUEST', 'Headers must be an object.');
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of Object.entries(value)) {
    const lower = name.toLowerCase();
    const allowed = ALLOWED_HEADERS.has(lower) && (contentType || lower !== 'content-type');
    if (!allowed || typeof header !== 'string') {
      throw new HostError('BAD_REQUEST', 'This request header is not allowed.');
    }
    if (header.length > 500 || /[^\t\x20-\x7e]/.test(header)) {
      throw new HostError('BAD_REQUEST', 'The header value is not allowed.');
    }
    if (Object.hasOwn(headers, lower)) {
      throw new HostError('BAD_REQUEST', 'A header is given twice.');
    }
    headers[lower] = header;
  }
  return headers;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Reads at most the cap, whatever `Content-Length` claims. */
async function readCapped(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > FETCH_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new HostError('TOO_LARGE', 'The response is over 2 MB.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** What a request that writes adds. */
export interface FetchWrite {
  method: Exclude<FetchMethod, 'GET'>;
  body: FetchBody | undefined;
  /** Throws when the write may not go out any more. Asked after the key was read, right before sending. */
  check(): void;
}

const unconfirmed = () => new HostError('UNCONFIRMED', 'The change may have gone through.');

/**
 * A GET, or with `write` a request that changes something. Once a write was handed to the browser, everything that
 * keeps the answer from the plugin is `UNCONFIRMED`, and nothing is ever sent again.
 */
export async function pluginFetch(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  timedOut: () => boolean,
  secret?: () => Promise<SecretHeader>,
  write?: FetchWrite,
): Promise<FetchResult> {
  let handed = false;
  try {
    // After the plugin's own headers were checked, so it can't set or override this one.
    const key = await secret?.();
    if (write) {
      write.check();
      // Out of time while the key was read: nothing has left.
      signal.throwIfAborted();
      handed = true;
    }
    const response = await fetcher(url.href, {
      method: write?.method ?? 'GET',
      headers: key ? { ...headers, [key.name]: key.value } : headers,
      ...(write?.body === undefined ? {} : { body: write.body }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal,
    });
    const bytes = await readCapped(response);
    const out: Record<string, string> = {};
    for (const name of RESPONSE_HEADERS) {
      const header = response.headers.get(name);
      if (header !== null) out[name] = header;
    }
    if (key && echoes(key.key, bytes, out)) {
      throw new HostError(write ? 'UNCONFIRMED' : 'BAD_REQUEST', 'The answer contained the key.');
    }
    return TEXTUAL.test(out['content-type'] ?? '')
      ? { status: response.status, headers: out, bodyText: new TextDecoder().decode(bytes) }
      : { status: response.status, headers: out, bodyBase64: base64(bytes) };
  } catch (error) {
    if (handed) {
      if (error instanceof HostError && error.code === 'UNCONFIRMED') throw error;
      throw unconfirmed();
    }
    if (error instanceof HostError) throw error;
    if (timedOut()) throw new HostError('TIMEOUT', 'The request took over 15 seconds.');
    throw new HostError('BAD_REQUEST', 'The request failed.');
  }
}
