import { describe, expect, it } from 'vitest';
import { cacheControlFor, contentTypeFor, downloadKey, serveDownload, type DownloadBucket } from './downloads.ts';
import worker from './worker.ts';

const PKG = 'arch/hive5-0.1.0-1-x86_64.pkg.tar.zst';
const pkgBytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) % 256);
const uploaded = new Date('2026-11-30T10:00:00Z');

/** Fake R2 bucket: an in-memory map with R2's head/get(range) semantics. */
function fakeBucket(files: Record<string, Uint8Array | string> = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : v]));
  const calls: { op: 'head' | 'get'; key: string; range?: { offset: number; length: number } }[] = [];
  const meta = (key: string, data: Uint8Array) => ({ size: data.byteLength, httpEtag: `"etag-${key.length}-${data.byteLength}"`, uploaded });
  const bucket: DownloadBucket = {
    head(key) {
      calls.push({ op: 'head', key });
      const data = store.get(key);
      return Promise.resolve(data ? meta(key, data) : null);
    },
    get(key, options) {
      calls.push({ op: 'get', key, range: options?.range });
      const data = store.get(key);
      if (!data) return Promise.resolve(null);
      const r = options?.range;
      const slice = r ? data.slice(r.offset, r.offset + r.length) : data;
      return Promise.resolve({ ...meta(key, data), body: new Response(slice).body! });
    },
  };
  return { bucket, calls, store };
}

const files = () => ({
  [PKG]: pkgBytes,
  [`${PKG}.sha256`]: 'abc  hive5-0.1.0-1-x86_64.pkg.tar.zst\n',
  'arch/LATEST': 'hive5-0.1.0-1-x86_64.pkg.tar.zst\n',
});
const req = (path: string, headers: Record<string, string> = {}, method = 'GET') => new Request(`https://hive5.run${path}`, { method, headers });
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

describe('downloadKey', () => {
  it.each([
    ['/download/arch/LATEST', 'arch/LATEST'],
    [`/download/${PKG}`, PKG],
    [`/download/${PKG}.sha256`, `${PKG}.sha256`],
    ['/download/a/b/c/d', 'a/b/c/d'],
  ])('%s -> %s', (path, key) => expect(downloadKey(path)).toBe(key));

  it.each([
    '/download/',
    '/download/arch/',
    '/download/arch',
    '/download//arch/LATEST',
    '/download/arch//LATEST',
    '/download/arch/../secret',
    '/download/arch/..',
    '/download/arch/a..b',
    '/download/.hidden',
    '/download/arch/.LATEST',
    '/download/arch/%2e%2e/x',
    '/download/arch/LATEST%00',
    '/download/LATEST',
    '/download/arch/a b',
    '/download/arch/a\\b',
    '/download/a/b/c/d/e',
    `/download/arch/${'x'.repeat(129)}`,
    '/video/hero.mp4',
  ])('%s -> rejected', (path) => expect(downloadKey(path)).toBeNull());
});

describe('content type and caching', () => {
  it('per file kind', () => {
    expect(contentTypeFor(PKG)).toBe('application/zstd');
    expect(contentTypeFor(`${PKG}.sha256`)).toBe('text/plain; charset=utf-8');
    expect(contentTypeFor('arch/LATEST')).toBe('text/plain; charset=utf-8');
    expect(contentTypeFor('arch/other.bin')).toBe('application/octet-stream');
    expect(cacheControlFor('arch/LATEST')).toBe('public, max-age=60');
    expect(cacheControlFor(PKG)).toBe('public, max-age=31536000, immutable');
    expect(cacheControlFor(`${PKG}.sha256`)).toBe('public, max-age=31536000, immutable');
  });
});

describe('serveDownload', () => {
  it('LATEST: 200, text/plain, short cache, validators', async () => {
    const res = await serveDownload(req('/download/arch/LATEST'), fakeBucket(files()).bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('etag')).toMatch(/^".+"$/);
    expect(res.headers.get('last-modified')).toBe('Mon, 30 Nov 2026 10:00:00 GMT');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe('hive5-0.1.0-1-x86_64.pkg.tar.zst\n');
  });

  it('package: 200, whole file, zstd, immutable, Accept-Ranges, Content-Length', async () => {
    const res = await serveDownload(req(`/download/${PKG}`), fakeBucket(files()).bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zstd');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe('1000');
    expect(await bytes(res)).toEqual(pkgBytes);
  });

  it('.sha256 is text/plain', async () => {
    const res = await serveDownload(req(`/download/${PKG}.sha256`), fakeBucket(files()).bucket);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await res.text()).toContain('hive5-0.1.0-1-x86_64.pkg.tar.zst');
  });

  it('Range: 206 with exactly those bytes, read as an R2 range', async () => {
    const { bucket, calls } = fakeBucket(files());
    const res = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=100-199' }), bucket);
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(res.headers.get('content-length')).toBe('100');
    expect(await bytes(res)).toEqual(pkgBytes.slice(100, 200));
    expect(calls.find((c) => c.op === 'get')?.range).toEqual({ offset: 100, length: 100 });
  });

  it('open and suffix ranges (resumed curl -C -)', async () => {
    const open = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=990-' }), fakeBucket(files()).bucket);
    expect(open.headers.get('content-range')).toBe('bytes 990-999/1000');
    expect(await bytes(open)).toEqual(pkgBytes.slice(990));
    const suffix = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=-5' }), fakeBucket(files()).bucket);
    expect(suffix.status).toBe(206);
    expect(await bytes(suffix)).toEqual(pkgBytes.slice(995));
  });

  it('unsatisfiable: 416 with bytes */size and no body', async () => {
    const res = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=1000-' }), fakeBucket(files()).bucket);
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */1000');
    expect((await bytes(res)).length).toBe(0);
  });

  it('multi-range and a stale If-Range get the whole file', async () => {
    const multi = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=0-1,5-6' }), fakeBucket(files()).bucket);
    expect(multi.status).toBe(200);
    const stale = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=0-9', 'if-range': '"old"' }), fakeBucket(files()).bucket);
    expect(stale.status).toBe(200);
    expect(await bytes(stale)).toEqual(pkgBytes);
  });

  it('If-Range with the current ETag keeps the range', async () => {
    const { bucket } = fakeBucket(files());
    const etag = (await serveDownload(req(`/download/${PKG}`, {}, 'HEAD'), bucket)).headers.get('etag')!;
    const res = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=0-9', 'if-range': etag }), bucket);
    expect(res.status).toBe(206);
  });

  it('If-None-Match / If-Modified-Since: 304 without a body', async () => {
    const { bucket } = fakeBucket(files());
    const first = await serveDownload(req('/download/arch/LATEST'), bucket);
    const etag = first.headers.get('etag')!;
    const byTag = await serveDownload(req('/download/arch/LATEST', { 'if-none-match': `W/${etag}` }), bucket);
    expect(byTag.status).toBe(304);
    expect(byTag.headers.get('etag')).toBe(etag);
    expect(byTag.body).toBeNull();
    const other = await serveDownload(req('/download/arch/LATEST', { 'if-none-match': '"nope"' }), bucket);
    expect(other.status).toBe(200);
    const byDate = await serveDownload(req('/download/arch/LATEST', { 'if-modified-since': 'Mon, 30 Nov 2026 10:00:00 GMT' }), bucket);
    expect(byDate.status).toBe(304);
    const older = await serveDownload(req('/download/arch/LATEST', { 'if-modified-since': 'Sun, 29 Nov 2026 10:00:00 GMT' }), bucket);
    expect(older.status).toBe(200);
  });

  it('HEAD: headers and length, no body, no object read', async () => {
    const { bucket, calls } = fakeBucket(files());
    const res = await serveDownload(req(`/download/${PKG}`, {}, 'HEAD'), bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('1000');
    expect(res.body).toBeNull();
    const ranged = await serveDownload(req(`/download/${PKG}`, { range: 'bytes=0-1' }, 'HEAD'), bucket);
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe('bytes 0-1/1000');
    expect(calls.every((c) => c.op === 'head')).toBe(true);
  });

  it('missing file: 404, not cached', async () => {
    const res = await serveDownload(req('/download/arch/hive5-9.9.9-1-x86_64.pkg.tar.zst'), fakeBucket(files()).bucket);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('no directory listing and no odd keys reach the bucket', async () => {
    const { bucket, calls } = fakeBucket(files());
    for (const path of [
      '/download/',
      '/download/arch',
      '/download/arch/',
      '/download/LATEST',
      '/download/arch/.LATEST',
      '/download//arch/LATEST',
      '/download/arch/%2e%2e/LATEST',
      '/download/arch/a%2fb',
    ]) {
      const res = await serveDownload(req(path), bucket);
      expect(res.status, path).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it('URL dot segments (also %2e%2e) are resolved before the check and stay inside /download/', async () => {
    const { bucket, calls } = fakeBucket(files());
    const res = await serveDownload(req('/download/arch/x/../LATEST'), bucket);
    expect(res.status).toBe(200);
    expect(calls[0]?.key).toBe('arch/LATEST');
    expect(new URL('https://hive5.run/download/arch/%2e%2e/%2e%2e/etc').pathname).toBe('/etc');
  });

  it('other methods: 405 with Allow', async () => {
    const res = await serveDownload(req('/download/arch/LATEST', {}, 'POST'), fakeBucket(files()).bucket);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
  });
});

describe('worker routing', () => {
  it('/download/* goes to R2, /video/* to the assets', async () => {
    const { bucket } = fakeBucket(files());
    const seen: string[] = [];
    const env = {
      DOWNLOADS: bucket,
      ASSETS: {
        fetch(r: Request) {
          seen.push(new URL(r.url).pathname);
          return Promise.resolve(new Response('video', { headers: { 'content-type': 'video/mp4' } }));
        },
      },
    };
    const dl = await worker.fetch(req('/download/arch/LATEST'), env);
    expect(await dl.text()).toBe('hive5-0.1.0-1-x86_64.pkg.tar.zst\n');
    const video = await worker.fetch(req('/video/hero.mp4'), env);
    expect(video.status).toBe(200);
    expect(seen).toEqual(['/video/hero.mp4']);
  });
});
