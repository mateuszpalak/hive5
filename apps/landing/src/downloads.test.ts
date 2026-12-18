import { describe, expect, it } from 'vitest';
import { APP_MANIFEST, downloadKey, releaseAsset, serveDownload, type Fetcher } from './downloads.ts';
import worker from './worker.ts';

const GH = 'https://github.com/mateuszpalak/hive5/releases/download';
const PKG_FILE = 'hive5-0.1.0-1-x86_64.pkg.tar.zst';
const PKG = `arch/${PKG_FILE}`;
const CORE = '0.1.0-g1a2b3c4d5e';

const req = (path: string, method = 'GET') => new Request(`https://hive5.run${path}`, { method });

function fakeGithub(files: Record<string, string> = {}, status?: number) {
  const calls: { url: string; init?: Parameters<Fetcher>[1] }[] = [];
  const fetcher: Fetcher = (url, init) => {
    calls.push({ url, init });
    if (status !== undefined) return Promise.resolve(new Response('', { status }));
    const body = files[url];
    return Promise.resolve(body === undefined ? new Response('Not Found', { status: 404 }) : new Response(body));
  };
  return { fetcher, calls };
}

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

describe('releaseAsset', () => {
  it.each([
    ['core/LATEST', { tag: 'core-latest', name: 'LATEST' }],
    [`core/${CORE}/hive5-core-x86_64-unknown-linux-musl`, { tag: `core-v${CORE}`, name: 'hive5-core-x86_64-unknown-linux-musl' }],
    [`core/${CORE}/SHA256SUMS`, { tag: `core-v${CORE}`, name: 'SHA256SUMS' }],
    ['arch/LATEST', { tag: 'arch-latest', name: 'LATEST' }],
    [PKG, { tag: 'arch-hive5-0.1.0-1-x86_64', name: PKG_FILE }],
    [`${PKG}.sha256`, { tag: 'arch-hive5-0.1.0-1-x86_64', name: `${PKG_FILE}.sha256` }],
  ])('%s', (key, asset) => expect(releaseAsset(key)).toEqual(asset));

  it.each(['core/LATEST/x', 'core/a/b/c', 'arch/other.bin', 'arch/a/b', 'desktop/x', 'a/b/c/d'])('%s -> none', (key) => expect(releaseAsset(key)).toBeNull());
});

describe('serveDownload', () => {
  it('a release file: 302 to its GitHub release asset, no upstream call', async () => {
    const { fetcher, calls } = fakeGithub();
    const res = await serveDownload(req(`/download/core/${CORE}/SHA256SUMS`), fetcher);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${GH}/core-v${CORE}/SHA256SUMS`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(calls).toEqual([]);
  });

  it('an Arch package and its checksum: 302 to the package release', async () => {
    const { fetcher } = fakeGithub();
    const pkg = await serveDownload(req(`/download/${PKG}`), fetcher);
    expect(pkg.headers.get('location')).toBe(`${GH}/arch-hive5-0.1.0-1-x86_64/${PKG_FILE}`);
    const sum = await serveDownload(req(`/download/${PKG}.sha256`, 'HEAD'), fetcher);
    expect(sum.status).toBe(302);
    expect(sum.headers.get('location')).toBe(`${GH}/arch-hive5-0.1.0-1-x86_64/${PKG_FILE}.sha256`);
  });

  it('LATEST: 200 text read from the pointer release, short cache, edge-cached upstream', async () => {
    const { fetcher, calls } = fakeGithub({ [`${GH}/core-latest/LATEST`]: `${CORE}\n` });
    const res = await serveDownload(req('/download/core/LATEST'), fetcher);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await res.text()).toBe(`${CORE}\n`);
    expect(calls[0]?.init?.cf).toEqual({ cacheTtl: 60, cacheEverything: true });
  });

  it('LATEST with HEAD: headers only', async () => {
    const { fetcher } = fakeGithub({ [`${GH}/arch-latest/LATEST`]: `${PKG_FILE}\n` });
    const res = await serveDownload(req('/download/arch/LATEST', 'HEAD'), fetcher);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('LATEST missing upstream: 404; upstream error or a malformed pointer: 502', async () => {
    expect((await serveDownload(req('/download/core/LATEST'), fakeGithub().fetcher)).status).toBe(404);
    expect((await serveDownload(req('/download/core/LATEST'), fakeGithub({}, 500).fetcher)).status).toBe(502);
    const evil = fakeGithub({ [`${GH}/core-latest/LATEST`]: '../../x\n' });
    expect((await serveDownload(req('/download/core/LATEST'), evil.fetcher)).status).toBe(502);
    const empty = fakeGithub({ [`${GH}/core-latest/LATEST`]: '' });
    expect((await serveDownload(req('/download/core/LATEST'), empty.fetcher)).status).toBe(502);
  });

  it('unknown keys: 404 without an upstream call', async () => {
    const { fetcher, calls } = fakeGithub();
    for (const path of ['/download/arch/other.bin', '/download/desktop/x', '/download/arch/../secret']) {
      const res = await serveDownload(req(path), fetcher);
      expect(res.status).toBe(404);
      expect(res.headers.get('location')).toBeNull();
    }
    expect(calls).toEqual([]);
  });

  it('URL dot segments (also %2e%2e) are resolved before the check and stay inside /download/', async () => {
    const res = await serveDownload(req(`/download/arch/x/../${PKG_FILE}`), fakeGithub().fetcher);
    expect(res.headers.get('location')).toBe(`${GH}/arch-hive5-0.1.0-1-x86_64/${PKG_FILE}`);
    expect(new URL('https://hive5.run/download/arch/%2e%2e/%2e%2e/etc').pathname).toBe('/etc');
  });

  it('other methods: 405 with Allow', async () => {
    const res = await serveDownload(req('/download/arch/LATEST', 'POST'), fakeGithub().fetcher);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
  });
});

describe('desktop app downloads', () => {
  const manifest = (version: unknown) => fakeGithub({ [APP_MANIFEST]: JSON.stringify({ version, platforms: {} }) });

  it.each([
    ['macos', 'Hive5_0.2.0_aarch64.dmg'],
    ['macos-intel', 'Hive5_0.2.0_x64.dmg'],
    ['windows', 'Hive5_0.2.0_x64-setup.exe'],
    ['linux-deb', 'Hive5_0.2.0_amd64.deb'],
    ['linux-rpm', 'Hive5-0.2.0-1.x86_64.rpm'],
    ['linux-appimage', 'Hive5_0.2.0_amd64.AppImage'],
  ])('app/%s: 302 to %s of the version latest.json names, short cache', async (name, file) => {
    const { fetcher, calls } = manifest('0.2.0');
    const res = await serveDownload(req(`/download/app/${name}`), fetcher);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${GH}/v0.2.0/${file}`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(calls[0]?.init?.cf).toEqual({ cacheTtl: 60, cacheEverything: true });
  });

  it('a leading v in latest.json is accepted, HEAD works', async () => {
    const res = await serveDownload(req('/download/app/macos', 'HEAD'), manifest('v0.1.0').fetcher);
    expect(res.headers.get('location')).toBe(`${GH}/v0.1.0/Hive5_0.1.0_aarch64.dmg`);
  });

  it('no published release: 404; upstream error, bad JSON or a malformed version: 502', async () => {
    expect((await serveDownload(req('/download/app/macos'), fakeGithub().fetcher)).status).toBe(404);
    expect((await serveDownload(req('/download/app/macos'), fakeGithub({}, 500).fetcher)).status).toBe(502);
    expect((await serveDownload(req('/download/app/macos'), fakeGithub({ [APP_MANIFEST]: 'not json' }).fetcher)).status).toBe(502);
    for (const version of ['../x', '0.1', 1, null, '0.1.0/../../x']) expect((await serveDownload(req('/download/app/windows'), manifest(version).fetcher)).status).toBe(502);
  });

  it('unknown app names: 404 without an upstream call', async () => {
    const { fetcher, calls } = fakeGithub();
    for (const path of ['/download/app/linux', '/download/app/toString', '/download/app/macos/x', '/download/app/__proto__']) expect((await serveDownload(req(path), fetcher)).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe('desktop app version', () => {
  const manifest = (version: unknown) => fakeGithub({ [APP_MANIFEST]: JSON.stringify({ version, platforms: {} }) });

  it('/download/version: JSON with the version latest.json names, short cache, edge-cached upstream', async () => {
    const { fetcher, calls } = manifest('v0.3.1');
    const res = await serveDownload(req('/download/version'), fetcher);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await res.json()).toEqual({ version: '0.3.1' });
    expect(calls[0]?.init?.cf).toEqual({ cacheTtl: 60, cacheEverything: true });
  });

  it('HEAD: headers only', async () => {
    const res = await serveDownload(req('/download/version', 'HEAD'), manifest('0.3.1').fetcher);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('no published release: 404; upstream error, bad JSON or a malformed version: 502, never a version', async () => {
    expect((await serveDownload(req('/download/version'), fakeGithub().fetcher)).status).toBe(404);
    expect((await serveDownload(req('/download/version'), fakeGithub({}, 500).fetcher)).status).toBe(502);
    expect((await serveDownload(req('/download/version'), fakeGithub({ [APP_MANIFEST]: 'not json' }).fetcher)).status).toBe(502);
    for (const version of ['../x', '0.1', 1, null, '<b>1.0.0</b>']) {
      const res = await serveDownload(req('/download/version'), manifest(version).fetcher);
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    }
  });

  it('only the exact path: /download/version/x is an unknown key', async () => {
    const { fetcher, calls } = manifest('0.3.1');
    expect((await serveDownload(req('/download/version/x'), fetcher)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('the worker routes it', async () => {
    const assets = { fetch: () => Promise.reject(new Error('assets must not be called')) };
    const original = globalThis.fetch;
    globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({ version: '0.3.1' })))) as typeof fetch;
    try {
      const res = await worker.fetch(req('/download/version'), { ASSETS: assets });
      expect(await res.json()).toEqual({ version: '0.3.1' });
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('worker routing', () => {
  it('/download/* goes to GitHub Releases, /video/* to the assets', async () => {
    const seen: string[] = [];
    const env = {
      ASSETS: {
        fetch(r: Request) {
          seen.push(new URL(r.url).pathname);
          return Promise.resolve(new Response('video', { headers: { 'content-type': 'video/mp4' } }));
        },
      },
    };
    const dl = await worker.fetch(req(`/download/${PKG}`), env);
    expect(dl.status).toBe(302);
    const video = await worker.fetch(req('/video/hero.mp4'), env);
    expect(video.status).toBe(200);
    expect(seen).toEqual(['/video/hero.mp4']);
  });
});
