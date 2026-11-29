/**
 * Content-type detection from magic bytes (never trust the client's declared type), image
 * dimensions from headers, and a text heuristic. Only the first SNIFF_BYTES of a file are needed.
 */

export const SNIFF_BYTES = 64 * 1024;

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.subarray(start, Math.min(end, b.length)));

/** Binary formats recognised by signature. */
function sniffBinary(b: Uint8Array): string | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'AVI ') return 'video/x-msvideo';
  if (startsWith(b, [0x42, 0x4d]) && b.length > 26) return 'image/bmp';
  if (startsWith(b, [0x00, 0x00, 0x01, 0x00])) return 'image/x-icon';
  if (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])) return 'image/tiff';
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (['avif', 'avis'].includes(brand)) return 'image/avif';
    if (['heic', 'heix', 'mif1', 'msf1', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (brand.startsWith('qt')) return 'video/quicktime';
    if (brand.startsWith('M4A')) return 'audio/mp4';
    return 'video/mp4';
  }
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return ascii(b, 0, 64).includes('webm') ? 'video/webm' : 'video/x-matroska';
  if (ascii(b, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(b, 0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(b, 0, 3) === 'ID3' || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3]) || startsWith(b, [0xff, 0xf2])) return 'audio/mpeg';
  if (ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06])) return sniffZip(b);
  if (startsWith(b, [0x1f, 0x8b])) return 'application/gzip';
  if (startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return 'application/x-7z-compressed';
  if (ascii(b, 0, 4) === 'Rar!') return 'application/vnd.rar';
  if (startsWith(b, [0x42, 0x5a, 0x68])) return 'application/x-bzip2';
  if (startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return 'application/x-xz';
  if (b.length > 262 && ascii(b, 257, 262) === 'ustar') return 'application/x-tar';
  if (startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'application/x-ole-storage';
  if (startsWith(b, [0x7f, 0x45, 0x4c, 0x46])) return 'application/x-executable';
  if (ascii(b, 0, 2) === 'MZ') return 'application/x-msdownload';
  if (ascii(b, 0, 15) === 'SQLite format 3' && b[15] === 0) return 'application/vnd.sqlite3';
  if (startsWith(b, [0x00, 0x61, 0x73, 0x6d])) return 'application/wasm';
  return null;
}

/** Office Open XML / OpenDocument / EPUB / JAR are zips — tell them apart by the first entry names. */
function sniffZip(b: Uint8Array): string {
  const head = ascii(b, 0, Math.min(b.length, 4096));
  if (head.includes('mimetypeapplication/vnd.oasis.opendocument.text')) return 'application/vnd.oasis.opendocument.text';
  if (head.includes('mimetypeapplication/vnd.oasis.opendocument.spreadsheet')) return 'application/vnd.oasis.opendocument.spreadsheet';
  if (head.includes('mimetypeapplication/vnd.oasis.opendocument.presentation')) return 'application/vnd.oasis.opendocument.presentation';
  if (head.includes('mimetypeapplication/epub+zip')) return 'application/epub+zip';
  if (head.includes('word/')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (head.includes('xl/')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (head.includes('ppt/')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (head.includes('META-INF/MANIFEST.MF')) return 'application/java-archive';
  return 'application/zip';
}

/** Extension → type for text formats (content decides text vs binary, the name decides the flavour). */
const TEXT_EXT: Record<string, string> = {
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  ndjson: 'application/x-ndjson',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  xml: 'application/xml',
  ini: 'text/plain',
  conf: 'text/plain',
  env: 'text/plain',
  sql: 'application/sql',
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'application/xhtml+xml',
  svg: 'image/svg+xml',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/javascript',
  ts: 'text/x-typescript',
  tsx: 'text/x-typescript',
  mts: 'text/x-typescript',
  cts: 'text/x-typescript',
  py: 'text/x-python',
  rb: 'text/x-ruby',
  go: 'text/x-go',
  rs: 'text/x-rust',
  java: 'text/x-java',
  kt: 'text/x-kotlin',
  swift: 'text/x-swift',
  c: 'text/x-c',
  h: 'text/x-c',
  cpp: 'text/x-c++',
  hpp: 'text/x-c++',
  cc: 'text/x-c++',
  cs: 'text/x-csharp',
  php: 'text/x-php',
  sh: 'text/x-shellscript',
  bash: 'text/x-shellscript',
  zsh: 'text/x-shellscript',
  ps1: 'text/plain',
  bat: 'text/plain',
  diff: 'text/x-diff',
  patch: 'text/x-diff',
  tex: 'text/x-tex',
  rtf: 'application/rtf',
  srt: 'text/plain',
  vtt: 'text/vtt',
  dockerfile: 'text/plain',
  makefile: 'text/plain',
  gitignore: 'text/plain',
  lock: 'text/plain',
  graphql: 'text/plain',
  proto: 'text/plain',
};

/** Legacy OLE container (doc/xls/ppt/msg) flavour by extension. */
const OLE_EXT: Record<string, string> = {
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  msg: 'application/vnd.ms-outlook',
};

export function extensionOf(name: string): string {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return base; // "Dockerfile", "Makefile", ".gitignore" → whole name
  return base.slice(dot + 1);
}

/** Heuristic: valid UTF-8 (allowing a truncated trailing sequence), no NULs, few control characters. */
export function looksLikeText(b: Uint8Array): boolean {
  if (b.length === 0) return true;
  let start = 0;
  if (startsWith(b, [0xef, 0xbb, 0xbf])) start = 3;
  let control = 0;
  for (let i = start; i < b.length; i++) {
    const c = b[i]!;
    if (c === 0) return false;
    if (c < 0x09 || (c > 0x0d && c < 0x20 && c !== 0x1b)) control++;
  }
  if (control > Math.max(2, (b.length - start) * 0.01)) return false;
  // validate UTF-8 (strip up to 3 bytes of a possibly cut multi-byte sequence at the end)
  for (let cut = 0; cut <= 3 && cut < b.length; cut++) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(start, b.length - cut));
      return true;
    } catch {
      /* try a shorter tail */
    }
  }
  return false;
}

/**
 * Decide the stored content type. Signatures win; text content gets its type from the extension
 * (`text/plain` by default — never `text/html` from a mislabelled `.txt`); unknown binaries are
 * `application/octet-stream` (the declared type is only used for the OLE flavour).
 */
export function sniffMime(head: Uint8Array, name: string): string {
  const ext = extensionOf(name);
  const bin = sniffBinary(head);
  if (bin === 'application/x-ole-storage') return OLE_EXT[ext] ?? 'application/octet-stream';
  if (bin) return bin;
  if (looksLikeText(head)) {
    const byExt = TEXT_EXT[ext];
    if (byExt) return byExt;
    // markup sniffed from content even without an extension: never served inline anyway
    const start = new TextDecoder().decode(head.subarray(0, 512)).trimStart().toLowerCase();
    if (start.startsWith('<!doctype html') || start.startsWith('<html')) return 'text/html';
    if (start.startsWith('<svg') || (start.startsWith('<?xml') && start.includes('<svg'))) return 'image/svg+xml';
    if (start.startsWith('<?xml')) return 'application/xml';
    return 'text/plain';
  }
  return 'application/octet-stream';
}

const TEXT_APP_TYPES = new Set(['application/json', 'application/x-ndjson', 'application/yaml', 'application/toml', 'application/xml', 'application/sql', 'application/xhtml+xml', 'image/svg+xml']);

/** Types whose content is (UTF-8) text — inlined for agents and indexed for search. */
export function isTextMime(mime: string): boolean {
  return mime.startsWith('text/') || TEXT_APP_TYPES.has(mime);
}

export interface ImageSize {
  width: number;
  height: number;
}

/** Pixel size from the header of PNG / JPEG / GIF / WEBP / BMP (null when unknown or truncated). */
export function imageSize(b: Uint8Array, mime: string): ImageSize | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    switch (mime) {
      case 'image/png':
        return b.length >= 24 ? { width: dv.getUint32(16), height: dv.getUint32(20) } : null;
      case 'image/gif':
        return b.length >= 10 ? { width: dv.getUint16(6, true), height: dv.getUint16(8, true) } : null;
      case 'image/bmp':
        return b.length >= 26 ? { width: Math.abs(dv.getInt32(18, true)), height: Math.abs(dv.getInt32(22, true)) } : null;
      case 'image/webp': {
        const chunk = ascii(b, 12, 16);
        if (chunk === 'VP8 ' && b.length >= 30) return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
        if (chunk === 'VP8L' && b.length >= 25) {
          const bits = dv.getUint32(21, true);
          return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
        }
        if (chunk === 'VP8X' && b.length >= 30) {
          const w = 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16));
          const h = 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16));
          return { width: w, height: h };
        }
        return null;
      }
      case 'image/jpeg': {
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) return null;
          const marker = b[i + 1]!;
          if (marker === 0xff) {
            i++;
            continue;
          }
          const len = dv.getUint16(i + 2);
          // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
          }
          i += 2 + len;
        }
        return null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Raster images we render as previews (thumbnails via sharp; others are shown as file cards). */
export const PREVIEWABLE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/tiff']);
