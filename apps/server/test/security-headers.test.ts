import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers.ts';

const THEME_SCRIPT = "document.documentElement.classList.add('dark');";

let webDist: string;
let app: TestApp;

const headersOf = async (t: TestApp, url: string) => (await t.app.inject({ method: 'GET', url })).headers;

beforeAll(async () => {
  webDist = await mkdtemp(join(tmpdir(), 'hive-web-'));
  await writeFile(join(webDist, 'index.html'), `<!doctype html><script>${THEME_SCRIPT}</script><script type="module" src="/assets/main.js"></script>`);
  app = await createTestApp({ env: { HIVE_WEB_DIST: webDist } });
});

afterAll(async () => {
  await app.close();
  await rm(webDist, { recursive: true, force: true });
});

describe('security headers (D169)', () => {
  it.each(['/', '/chat/some-channel', '/api/health', '/api/me', '/api/missing'])('protects %s', async (url) => {
    const headers = await headersOf(app, url);
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('same-origin');
  });

  it('allows the inline script of index.html by hash and no other inline script', async () => {
    const csp = String((await headersOf(app, '/'))['content-security-policy']);
    const hash = createHash('sha256').update(THEME_SCRIPT).digest('base64');
    expect(csp).toContain(`script-src 'self' 'sha256-${hash}';`);
    expect(csp).toContain("img-src 'self' data: blob: https://*.googleusercontent.com;");
    expect(csp).toContain("connect-src 'self';");
  });

  it('asks for https only when the public address is https', async () => {
    expect((await headersOf(app, '/'))['strict-transport-security']).toBeUndefined();
    const secure = await createTestApp({ env: { HIVE_BASE_URL: 'https://hive.example.com' } });
    try {
      expect((await headersOf(secure, '/api/health'))['strict-transport-security']).toBe('max-age=31536000');
    } finally {
      await secure.close();
    }
  });
});
