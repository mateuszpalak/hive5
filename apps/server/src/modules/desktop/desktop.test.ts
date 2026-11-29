import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createManifestSource, pickUpdate, type StaticManifest } from './updates.ts';

const manifest: StaticManifest = {
  version: 'v0.2.0',
  notes: 'Nowości',
  pub_date: '2026-11-20T10:00:00Z',
  platforms: {
    'darwin-aarch64': { url: 'https://example.com/Hive_aarch64.app.tar.gz', signature: 'sig-mac' },
    'linux-x86_64-appimage': { url: 'https://example.com/Hive5.AppImage', signature: 'sig-linux' },
  },
};

describe('pickUpdate', () => {
  it('returns the platform entry only for newer versions', () => {
    expect(pickUpdate(manifest, 'darwin', 'aarch64', '0.1.0')).toEqual({
      version: '0.2.0',
      notes: 'Nowości',
      pub_date: '2026-11-20T10:00:00Z',
      url: 'https://example.com/Hive_aarch64.app.tar.gz',
      signature: 'sig-mac',
    });
    expect(pickUpdate(manifest, 'linux', 'x86_64', '0.1.0')?.signature).toBe('sig-linux');
    expect(pickUpdate(manifest, 'darwin', 'aarch64', '0.2.0')).toBeNull();
    expect(pickUpdate(manifest, 'windows', 'x86_64', '0.1.0')).toBeNull();
  });

  it('caches the remote manifest and survives failures', async () => {
    let calls = 0;
    const source = createManifestSource({
      url: 'https://example.com/latest.json',
      file: '/nonexistent/latest.json',
      fetchImpl: (async () => {
        calls++;
        return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    expect((await source.get())?.version).toBe('v0.2.0');
    await source.get();
    expect(calls).toBe(1);
    const broken = createManifestSource({ url: 'https://example.com/x', file: '/nonexistent', fetchImpl: (async () => new Response('nope', { status: 500 })) as typeof fetch });
    expect(await broken.get()).toBeNull();
  });
});

describe('GET /api/desktop/updates', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ modules: ['desktop'] });
    await mkdir(join(t.config.dataDir, 'desktop'), { recursive: true });
    await writeFile(join(t.config.dataDir, 'desktop', 'latest.json'), JSON.stringify(manifest));
  });
  afterAll(() => t?.close());

  it('serves the Tauri dynamic manifest or 204', async () => {
    const res = await t.app.inject({ url: '/api/desktop/updates/darwin/aarch64/0.1.0' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ version: '0.2.0', url: 'https://example.com/Hive_aarch64.app.tar.gz', signature: 'sig-mac' });
    expect((await t.app.inject({ url: '/api/desktop/updates/darwin/aarch64/0.2.0' })).statusCode).toBe(204);
    expect((await t.app.inject({ url: '/api/desktop/updates/plan9/x86_64/0.1.0' })).statusCode).toBe(204);
  });
});
