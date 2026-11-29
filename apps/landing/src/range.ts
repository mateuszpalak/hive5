/**
 * Byte-range support for the landing's hero video (PLQ-482).
 *
 * Workers Static Assets answer a `Range` request with `200` and the whole file (documented
 * limitation: https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/#range-requests),
 * but Safari plays an mp4 only from a server that returns `206 Partial Content`. `worker.ts` routes
 * `/video/*` here (`run_worker_first`); this module fetches the file through the `ASSETS` binding
 * and answers one byte range. Plain web APIs only, so the tests run in Node.
 */

/** Inclusive byte offsets, `0 <= start <= end < size`. */
export type ByteRange = { start: number; end: number };

/**
 * Parses a `Range` header against a representation of `size` bytes (RFC 9110 §14.1.2).
 * - `null`: serve the whole file with `200` (no header, another unit, unparsable syntax, or more
 *   than one range: multi-range is deliberately not supported).
 * - `'unsatisfiable'`: answer `416` (start at or past the end, inverted bounds, `bytes=-0`).
 */
export function parseRange(header: string | null, size: number): ByteRange | 'unsatisfiable' | null {
  if (header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m) return null;
  const [, first = '', last = ''] = m;
  if (first === '' && last === '') return null;
  const a = first === '' ? null : Number(first);
  const b = last === '' ? null : Number(last);
  if ((a !== null && !Number.isSafeInteger(a)) || (b !== null && !Number.isSafeInteger(b))) return null;

  if (a === null) {
    // suffix range: the last `b` bytes
    if (b === null || b === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - b), end: size - 1 };
  }
  if (b !== null && b < a) return 'unsatisfiable';
  if (a >= size) return 'unsatisfiable';
  return { start: a, end: b === null ? size - 1 : Math.min(b, size - 1) };
}

/**
 * `If-Range` (RFC 9110 §13.1.5): the range applies only while the validator still matches. An
 * entity tag must match strongly (a weak tag never does); a date must equal `Last-Modified`.
 */
export function ifRangeMatches(ifRange: string | null, etag: string | null, lastModified: string | null): boolean {
  if (ifRange === null) return true;
  const v = ifRange.trim();
  if (v.startsWith('"') || v.startsWith('W/')) return etag !== null && !v.startsWith('W/') && !etag.startsWith('W/') && v === etag;
  return lastModified !== null && v === lastModified;
}

export type AssetFetcher = { fetch(request: Request): Promise<Response> };

/**
 * Serves `request` from `assets` with single-range support. Anything but a plain `200` without a
 * content coding (304, 404, compressed text) passes through untouched.
 *
 * The file is read into memory: inside the Worker an `ASSETS` response carries no Content-Length
 * header (the length lives on the body), and `Content-Range` needs the total size. That is fine
 * for what is routed here: the hero loops in `public/video/` are 0.5-1.7 MB (Workers memory limit
 * 128 MB). Don't route large downloads through this.
 */
export async function serveWithRanges(request: Request, assets: AssetFetcher): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return assets.fetch(request);
  const isHead = request.method === 'HEAD';
  // Always ask the assets for GET: the size comes from the body.
  const asset = await assets.fetch(isHead ? new Request(request, { method: 'GET' }) : request);
  if (asset.status !== 200 || asset.headers.has('content-encoding')) {
    if (!isHead) return asset;
    await asset.body?.cancel();
    return new Response(null, { status: asset.status, statusText: asset.statusText, headers: asset.headers });
  }

  const file = new Uint8Array(await asset.arrayBuffer());
  const size = file.byteLength;
  const headers = new Headers(asset.headers);
  headers.set('accept-ranges', 'bytes');
  const range = ifRangeMatches(request.headers.get('if-range'), headers.get('etag'), headers.get('last-modified')) ? parseRange(request.headers.get('range'), size) : null;

  if (range === 'unsatisfiable') {
    headers.delete('content-length');
    headers.delete('content-type');
    headers.set('content-range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  const status = range === null ? 200 : 206;
  const body = range === null ? file : file.subarray(range.start, range.end + 1);
  if (range !== null) headers.set('content-range', `bytes ${range.start}-${range.end}/${size}`);
  headers.set('content-length', String(body.byteLength));
  return new Response(isHead ? null : body, { status, headers });
}
