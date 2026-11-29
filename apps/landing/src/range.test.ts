import { describe, expect, it } from 'vitest';
import { ifRangeMatches, parseRange, serveWithRanges, type AssetFetcher } from './range.ts';

describe('parseRange', () => {
  const size = 1000;
  it.each([
    ['bytes=0-1023', { start: 0, end: 999 }],
    ['bytes=0-1', { start: 0, end: 1 }],
    ['bytes=100-199', { start: 100, end: 199 }],
    ['bytes=999-999', { start: 999, end: 999 }],
    ['bytes=500-', { start: 500, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=-5000', { start: 0, end: 999 }],
    ['BYTES=0-0', { start: 0, end: 0 }],
    [' bytes=1-2 ', { start: 1, end: 2 }],
  ])('%s -> range', (header, want) => expect(parseRange(header, size)).toEqual(want));

  it.each(['bytes=1000-', 'bytes=1000-2000', 'bytes=5-4', 'bytes=-0'])('%s -> unsatisfiable', (header) => expect(parseRange(header, size)).toBe('unsatisfiable'));

  it('an empty file satisfies no range', () => {
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable');
    expect(parseRange('bytes=-1', 0)).toBe('unsatisfiable');
  });

  it.each([null, '', 'bytes=', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6', 'bytes=a-b', 'bytes=0-1 x', 'bytes=99999999999999999999-'])('%s -> ignored (200)', (header) =>
    expect(parseRange(header, size)).toBeNull(),
  );
});

describe('ifRangeMatches', () => {
  const etag = '"abc"';
  const lm = 'Sun, 29 Nov 2026 10:00:00 GMT';
  it('no If-Range always matches', () => expect(ifRangeMatches(null, etag, lm)).toBe(true));
  it('strong etag must be equal', () => {
    expect(ifRangeMatches('"abc"', etag, lm)).toBe(true);
    expect(ifRangeMatches('"old"', etag, lm)).toBe(false);
    expect(ifRangeMatches('"abc"', null, lm)).toBe(false);
  });
  it('weak tags never match', () => {
    expect(ifRangeMatches('W/"abc"', etag, lm)).toBe(false);
    expect(ifRangeMatches('W/"abc"', 'W/"abc"', lm)).toBe(false);
  });
  it('date must equal Last-Modified', () => {
    expect(ifRangeMatches(lm, etag, lm)).toBe(true);
    expect(ifRangeMatches('Sat, 28 Nov 2026 10:00:00 GMT', etag, lm)).toBe(false);
    expect(ifRangeMatches(lm, etag, null)).toBe(false);
  });
});

describe('serveWithRanges', () => {
  const file = Uint8Array.from({ length: 300 }, (_, i) => i % 256);
  const assetHeaders = {
    'content-type': 'video/mp4',
    'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
    etag: '"v1"',
  };
  /** Fake ASSETS binding: like Workers Static Assets it ignores Range and streams the body in chunks. */
  function fakeAssets(init: { status?: number; headers?: Record<string, string>; chunk?: number } = {}) {
    const seen: Request[] = [];
    const assets: AssetFetcher = {
      fetch(req) {
        seen.push(req);
        const status = init.status ?? 200;
        if (req.method === 'HEAD') return Promise.resolve(new Response(null, { status, headers: { ...assetHeaders, ...init.headers } }));
        const step = init.chunk ?? 64;
        let i = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            if (i >= file.length) return c.close();
            c.enqueue(file.slice(i, i + step));
            i += step;
          },
        });
        // no Content-Length header: inside a Worker the ASSETS response has none either
        return Promise.resolve(new Response(status === 200 ? body : null, { status, headers: { ...assetHeaders, ...init.headers } }));
      },
    };
    return { assets, seen };
  }
  const get = (headers: Record<string, string> = {}, method = 'GET') => new Request('https://hive5.run/video/hero.mp4', { method, headers });
  const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

  it('no Range: 200, whole file, Accept-Ranges, cache headers kept', async () => {
    const res = await serveWithRanges(get(), fakeAssets().assets);
    expect(res.status).toBe(200);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('cache-control')).toBe(assetHeaders['cache-control']);
    expect(res.headers.get('content-length')).toBe('300');
    expect(await bytes(res)).toEqual(file);
  });

  it('bytes=0-1 (Safari probe): 206 with two bytes', async () => {
    const res = await serveWithRanges(get({ range: 'bytes=0-1' }), fakeAssets().assets);
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-1/300');
    expect(res.headers.get('content-length')).toBe('2');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(await bytes(res)).toEqual(file.slice(0, 2));
  });

  it('a range across chunk boundaries returns exactly those bytes', async () => {
    const res = await serveWithRanges(get({ range: 'bytes=60-200' }), fakeAssets({ chunk: 7 }).assets);
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 60-200/300');
    expect(await bytes(res)).toEqual(file.slice(60, 201));
  });

  it('open and suffix ranges', async () => {
    const open = await serveWithRanges(get({ range: 'bytes=250-' }), fakeAssets().assets);
    expect(open.headers.get('content-range')).toBe('bytes 250-299/300');
    expect(await bytes(open)).toEqual(file.slice(250));
    const suffix = await serveWithRanges(get({ range: 'bytes=-10' }), fakeAssets().assets);
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 290-299/300');
    expect(await bytes(suffix)).toEqual(file.slice(290));
  });

  it('unsatisfiable: 416 with bytes */size and no body', async () => {
    const res = await serveWithRanges(get({ range: 'bytes=300-' }), fakeAssets().assets);
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */300');
    expect((await bytes(res)).length).toBe(0);
  });

  it('multi-range is ignored: 200 with the whole file', async () => {
    const res = await serveWithRanges(get({ range: 'bytes=0-1,5-6' }), fakeAssets().assets);
    expect(res.status).toBe(200);
    expect(await bytes(res)).toEqual(file);
  });

  it('If-Range with the current ETag keeps the range, a stale one gets the whole file', async () => {
    const fresh = await serveWithRanges(get({ range: 'bytes=0-9', 'if-range': '"v1"' }), fakeAssets().assets);
    expect(fresh.status).toBe(206);
    const stale = await serveWithRanges(get({ range: 'bytes=0-9', 'if-range': '"v0"' }), fakeAssets().assets);
    expect(stale.status).toBe(200);
    expect(await bytes(stale)).toEqual(file);
  });

  it('HEAD asks the assets for GET (for the size) and answers without a body', async () => {
    const { assets, seen } = fakeAssets();
    const plain = await serveWithRanges(get({}, 'HEAD'), assets);
    expect(seen[0]?.method).toBe('GET');
    expect(plain.status).toBe(200);
    expect(plain.headers.get('accept-ranges')).toBe('bytes');
    expect(plain.body).toBeNull();
    const ranged = await serveWithRanges(get({ range: 'bytes=0-1023' }, 'HEAD'), assets);
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe('bytes 0-299/300');
    expect(ranged.body).toBeNull();
  });

  it('non-200 asset answers (304, 404) pass through untouched', async () => {
    const notModified = await serveWithRanges(get({ range: 'bytes=0-1', 'if-none-match': '"v1"' }), fakeAssets({ status: 304 }).assets);
    expect(notModified.status).toBe(304);
    expect(notModified.headers.has('content-range')).toBe(false);
    const missing = await serveWithRanges(get({ range: 'bytes=0-1' }), fakeAssets({ status: 404 }).assets);
    expect(missing.status).toBe(404);
  });

  it('a content-coded response is not sliced', async () => {
    const res = await serveWithRanges(get({ range: 'bytes=0-1' }), fakeAssets({ headers: { 'content-encoding': 'br' } }).assets);
    expect(res.status).toBe(200);
    expect(res.headers.has('accept-ranges')).toBe(false);
  });
});
