// Sniffing a file's type from its first bytes. Pure code, shared by the server (what it
// stores and serves) and the app (what it may play).

/** The images a browser may show inline. Everything else is served as a download. */
export const BLOB_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

/** Every mime a blob can be stored with. */
export type BlobType =
  | (typeof BLOB_TYPES)[number]
  | 'audio/mpeg'
  | 'audio/mp4'
  | 'audio/wav'
  | 'audio/ogg'
  | 'audio/flac'
  | 'video/mp4'
  | 'video/webm'
  | 'application/pdf'
  | 'application/octet-stream';

/** The audio and video types an attachment gets a Play button for. */
export const PLAYABLE_TYPES: ReadonlySet<string> = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'video/mp4',
  'video/webm',
]);

export function isPlayable(type: string): boolean {
  return PLAYABLE_TYPES.has(type);
}

const VIDEO_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'dash',
  'mmp4',
]);

/**
 * The type the first bytes of a file say it is. Never null: what is not recognised, SVG and
 * HTML included, is `application/octet-stream`. The declared Content-Type is not used.
 */
export function sniffBlobType(head: Uint8Array): BlobType {
  const startsWith = (offset: number, text: string) =>
    head.length >= offset + text.length &&
    [...text].every((ch, i) => head[offset + i] === ch.charCodeAt(0));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (
    head.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => head[i] === byte)
  ) {
    return 'image/png';
  }
  if (startsWith(0, 'GIF87a') || startsWith(0, 'GIF89a')) return 'image/gif';
  if (startsWith(0, 'RIFF') && startsWith(8, 'WEBP')) return 'image/webp';
  if (startsWith(0, 'RIFF') && startsWith(8, 'WAVE')) return 'audio/wav';
  if (startsWith(4, 'ftyp')) {
    const brand = String.fromCharCode(...head.slice(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    if (VIDEO_BRANDS.has(brand)) return 'video/mp4';
    return 'application/octet-stream';
  }
  if (startsWith(0, 'OggS')) return 'audio/ogg';
  if (startsWith(0, 'fLaC')) return 'audio/flac';
  if (startsWith(0, '%PDF-')) return 'application/pdf';
  if (startsWith(0, 'ID3')) return 'audio/mpeg';
  // MPEG frame sync; layer bits 00 are reserved, which also keeps AAC (ADTS) out.
  if (head.length >= 2 && head[0] === 0xff && ((head[1] as number) & 0xe0) === 0xe0) {
    return ((head[1] as number) & 0x06) !== 0 ? 'audio/mpeg' : 'application/octet-stream';
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    // The EBML DocType sits in the first bytes: "webm" or "matroska".
    const text = String.fromCharCode(...head.slice(4));
    return text.includes('webm') ? 'video/webm' : 'application/octet-stream';
  }
  return 'application/octet-stream';
}

/** Bytes needed to tell the types apart (the WebM DocType is within the first 64). */
export const SNIFF_BYTES = 64;
