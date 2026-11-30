/**
 * `https://hive5.run/download/<key>`: desktop packages from the R2 bucket `hive5-downloads`
 * (binding `DOWNLOADS`, PLQ-501). `worker.ts` routes `/download/*` here (`run_worker_first`).
 *
 * Layout written by `packaging/arch/release.sh`:
 *   arch/LATEST                                one line: the current package file name
 *   arch/hive5-<ver>-<rel>-x86_64.pkg.tar.zst  the package (immutable, never overwritten)
 *   arch/hive5-<ver>-<rel>-x86_64.pkg.tar.zst.sha256
 *
 * GET and HEAD only, one byte range (`parseRange` / `ifRangeMatches` from range.ts), ETag and
 * Last-Modified with `If-None-Match` / `If-Modified-Since`, no directory listing, and a strict key
 * syntax (no `..`, no percent-encoding, no empty segments). Plain web APIs plus a minimal R2 shape,
 * so the tests run in Node with a fake bucket.
 */
import { ifRangeMatches, parseRange } from './range.ts';

/** The subset of an R2 object this module reads. */
export type DownloadObject = {
  size: number;
  /** quoted ETag, as R2 returns it in `httpEtag` */
  httpEtag: string;
  uploaded: Date;
};
export type DownloadObjectBody = DownloadObject & { body: ReadableStream<Uint8Array> };
/** The subset of an `R2Bucket` binding this module uses. */
export type DownloadBucket = {
  head(key: string): Promise<DownloadObject | null>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<DownloadObjectBody | null>;
};

export const DOWNLOAD_PREFIX = '/download/';
/** One path segment: starts with a letter or digit, then letters, digits and `._+-`. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
/** `<platform>/<file>`, at most two directory levels below that. */
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 4;

/** Short-lived pointers: a release moves them, clients and the edge pick it up within a minute. */
const MUTABLE = new Set(['LATEST']);

/**
 * The bucket key for a request path, or `null` when the path is not a valid file key (directory,
 * traversal, encoded characters, odd names). Validation runs on the raw path: `URL` has already
 * resolved `.` / `..` segments, and anything percent-encoded is refused rather than decoded.
 */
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
  // released files are never overwritten (a new release gets a new pkgver / pkgrel)
  return MUTABLE.has(name) ? 'public, max-age=60' : 'public, max-age=31536000, immutable';
}

function plain(status: number, text: string, extra: Record<string, string> = {}, head = false): Response {
  return new Response(head ? null : `${text}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
  });
}

/** `If-None-Match`: `*` or a list of entity tags, compared weakly (RFC 9110 §13.1.2). */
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
  // deleted between head() and get()
  if (object === null) return plain(404, 'Not Found');
  return new Response(object.body, { status, headers });
}
