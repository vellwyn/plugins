/** What `ui.saveFile` may save. */
import { DOCUMENT_LIMITS, utf8Length } from './plugin-block';
import { bytesOf } from './document-host';
import { HostError } from './errors';
import { string } from './values';

export const SAVE_NAME_MAX = 100;

/** Type -> file ending. The plugin's own format is passed as its ending. */
const ENDINGS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'text/csv': 'csv',
  'text/plain': 'txt',
  'text/markdown': 'md',
};
/** Types whose first bytes are checked. */
const SNIFFED = new Set(['image/png', 'image/jpeg', 'application/pdf']);

/** No folders, control or direction characters or leading dots; 100 characters with the ending. */
export function cleanFileName(name: string, ending: string): string {
  const base = (name.split(/[/\\]/).pop() ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/^[.\s]+/, '');
  const suffix = `.${ending}`;
  const stem = base.toLowerCase().endsWith(suffix) ? base.slice(0, -suffix.length) : base;
  return `${stem.slice(0, SAVE_NAME_MAX - suffix.length).trim() || 'file'}${suffix}`;
}

export function checkSaveFile(
  params: Record<string, unknown>,
  check: {
    /** The `extension` of the document that is open. */
    extension: string | undefined;
    sniff(head: Uint8Array): string;
    checkSvg(svg: string): boolean;
  },
): { name: string; bytes: Uint8Array; type: string } {
  const type = string(params.type, 'type');
  const own = check.extension !== undefined && type === check.extension;
  const ending = own ? type : Object.hasOwn(ENDINGS, type) ? ENDINGS[type] : undefined;
  if (!ending) throw new HostError('BAD_REQUEST', 'This type of file can not be saved.');
  const bytes = bytesOf(params.bytes, DOCUMENT_LIMITS.saveFileBytes);
  if (SNIFFED.has(type) && check.sniff(bytes.subarray(0, 64)) !== type) {
    throw new HostError('BAD_REQUEST', 'The file is not of this type.');
  }
  if (type === 'image/svg+xml') {
    let svg: string;
    try {
      svg = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new HostError('BAD_REQUEST', 'The file is not of this type.');
    }
    if (utf8Length(svg) === 0 || !check.checkSvg(svg)) {
      throw new HostError('BAD_REQUEST', 'The SVG was refused.');
    }
  }
  const name = cleanFileName(string(params.name, 'name'), ending);
  return { name, bytes, type: own ? 'application/octet-stream' : type };
}
