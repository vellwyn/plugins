/** `net.fetch`: an anonymous GET to a host the manifest names, with a time and size cap. */
import { HostError } from './errors';
import type { FetchResult } from '../sdk/protocol';

export const FETCH_TIMEOUT_MS = 15_000;
export const FETCH_MAX_BYTES = 2 * 1024 * 1024;
const REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'if-none-match',
  'if-modified-since',
]);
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

export function checkFetchHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HostError('BAD_REQUEST', 'Headers must be an object.');
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of Object.entries(value)) {
    if (!REQUEST_HEADERS.has(name.toLowerCase()) || typeof header !== 'string') {
      throw new HostError('BAD_REQUEST', 'This request header is not allowed.');
    }
    if (header.length > 500 || /[^\t\x20-\x7e]/.test(header)) {
      throw new HostError('BAD_REQUEST', 'The header value is not allowed.');
    }
    headers[name] = header;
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

export async function pluginFetch(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  timedOut: () => boolean,
): Promise<FetchResult> {
  try {
    const response = await fetcher(url.href, {
      method: 'GET',
      headers,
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
    return TEXTUAL.test(out['content-type'] ?? '')
      ? { status: response.status, headers: out, bodyText: new TextDecoder().decode(bytes) }
      : { status: response.status, headers: out, bodyBase64: base64(bytes) };
  } catch (error) {
    if (error instanceof HostError) throw error;
    if (timedOut()) throw new HostError('TIMEOUT', 'The request took over 15 seconds.');
    throw new HostError('BAD_REQUEST', 'The request failed.');
  }
}
