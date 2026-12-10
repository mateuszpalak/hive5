import { ifRangeMatches, parseRange } from './range.ts';

export type DownloadObject = {
  size: number;
  httpEtag: string;
  uploaded: Date;
};
export type DownloadObjectBody = DownloadObject & { body: ReadableStream<Uint8Array> };
export type DownloadBucket = {
  head(key: string): Promise<DownloadObject | null>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<DownloadObjectBody | null>;
};

export const DOWNLOAD_PREFIX = '/download/';
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 4;

const MUTABLE = new Set(['LATEST']);

export function downloadKey(pathname: string): string | null {
  if (!pathname.startsWith(DOWNLOAD_PREFIX)) return null;
  const key = pathname.slice(DOWNLOAD_PREFIX.length);
  const parts = key.split('/');
  if (parts.length < MIN_SEGMENTS || parts.length > MAX_SEGMENTS) return null;
  for (const p of parts) if (!SEGMENT.test(p) || p.includes('..')) return null;
  return key;
}

export function contentTypeFor(key: string): string {
  const name = key.slice(key.lastIndexOf('/') + 1);
  if (name.endsWith('.pkg.tar.zst') || name.endsWith('.zst')) return 'application/zstd';
  if (name.endsWith('.sha256') || MUTABLE.has(name)) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

export function cacheControlFor(key: string): string {
  const name = key.slice(key.lastIndexOf('/') + 1);
  return MUTABLE.has(name) ? 'public, max-age=60' : 'public, max-age=31536000, immutable';
}

function plain(status: number, text: string, extra: Record<string, string> = {}, head = false): Response {
  return new Response(head ? null : `${text}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
  });
}

function noneMatch(header: string, etag: string): boolean {
  if (header.trim() === '*') return true;
  const bare = (t: string) => t.trim().replace(/^W\//, '');
  return header.split(',').some((t) => bare(t) === bare(etag));
}

export async function serveDownload(request: Request, bucket: DownloadBucket): Promise<Response> {
  const isHead = request.method === 'HEAD';
  if (request.method !== 'GET' && !isHead) return plain(405, 'Method Not Allowed', { allow: 'GET, HEAD' }, false);

  const key = downloadKey(new URL(request.url).pathname);
  if (key === null) return plain(404, 'Not Found', {}, isHead);

  const meta = await bucket.head(key);
  if (meta === null) return plain(404, 'Not Found', {}, isHead);

  const lastModified = meta.uploaded.toUTCString();
  const headers = new Headers({
    'content-type': contentTypeFor(key),
    'cache-control': cacheControlFor(key),
    etag: meta.httpEtag,
    'last-modified': lastModified,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
  });

  const inm = request.headers.get('if-none-match');
  const ims = request.headers.get('if-modified-since');
  if (inm !== null ? noneMatch(inm, meta.httpEtag) : ims !== null && !Number.isNaN(Date.parse(ims)) && Math.floor(meta.uploaded.getTime() / 1000) <= Date.parse(ims) / 1000) {
    headers.delete('content-type');
    return new Response(null, { status: 304, headers });
  }

  const size = meta.size;
  const range = ifRangeMatches(request.headers.get('if-range'), meta.httpEtag, lastModified) ? parseRange(request.headers.get('range'), size) : null;
  if (range === 'unsatisfiable') {
    headers.delete('content-type');
    headers.set('content-range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  const length = range === null ? size : range.end - range.start + 1;
  headers.set('content-length', String(length));
  if (range !== null) headers.set('content-range', `bytes ${range.start}-${range.end}/${size}`);
  const status = range === null ? 200 : 206;
  if (isHead) return new Response(null, { status, headers });

  const object = await bucket.get(key, range === null ? undefined : { range: { offset: range.start, length } });
  if (object === null) return plain(404, 'Not Found');
  return new Response(object.body, { status, headers });
}
