export type ByteRange = { start: number; end: number };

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
    if (b === null || b === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - b), end: size - 1 };
  }
  if (b !== null && b < a) return 'unsatisfiable';
  if (a >= size) return 'unsatisfiable';
  return { start: a, end: b === null ? size - 1 : Math.min(b, size - 1) };
}

export function ifRangeMatches(ifRange: string | null, etag: string | null, lastModified: string | null): boolean {
  if (ifRange === null) return true;
  const v = ifRange.trim();
  if (v.startsWith('"') || v.startsWith('W/')) return etag !== null && !v.startsWith('W/') && !etag.startsWith('W/') && v === etag;
  return lastModified !== null && v === lastModified;
}

export type AssetFetcher = { fetch(request: Request): Promise<Response> };

export async function serveWithRanges(request: Request, assets: AssetFetcher): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return assets.fetch(request);
  const isHead = request.method === 'HEAD';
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
