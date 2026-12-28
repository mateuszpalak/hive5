import { describe, expect, it } from 'vitest';
import { newPreviewLabel, PreviewAddress } from '../preview/address.ts';
import { cookieValues, locationInPreview, requestHeadersForApp, responseHeadersForBrowser } from '../preview/headers.ts';
import { safePreviewAddress } from '../preview/start.ts';

const HIVE = 'https://hive.example.com';

describe('the address of previews (PLQ-913, D194)', () => {
  it.each([
    'https://*.example.com',
    'https://*.preview.example.com',
    'https://*.hive.example.com',
    'http://*.previews.net',
    'https://previews.net',
    'https://*.net',
    'https://*.10.0.0.1',
    'https://user@*.previews.net',
    'https://*.previews.net/path',
    'ftp://*.previews.net',
    '*',
  ])('refuses %s next to a Hive5 on hive.example.com', (value) => {
    expect(safePreviewAddress(value, [HIVE])).toBeNull();
  });

  it('refuses the site of any address the app may be used from', () => {
    expect(safePreviewAddress('https://*.previews.net', [HIVE])).not.toBeNull();
    expect(safePreviewAddress('https://*.previews.net', [HIVE, 'https://app.previews.net'])).toBeNull();
    expect(safePreviewAddress('http://*.hive.localhost:3560', ['http://hive.localhost:3560'])).toBeNull();
  });

  it('takes only its own labels on localhost and the whole domain elsewhere', () => {
    const label = newPreviewLabel();
    const local = PreviewAddress.parse('http://*.localhost:3560')!;
    expect(local.owns('localhost')).toBe(false);
    expect(local.owns('tauri.localhost')).toBe(false);
    expect(local.owns(`${label}.localhost`)).toBe(true);
    const remote = PreviewAddress.parse('https://*.previews.net')!;
    expect(remote.owns('previews.net')).toBe(true);
    expect(remote.owns('evilpreviews.net')).toBe(false);
    expect(remote.labelOf(`${label}.previews.net`)).toBe(label);
    expect(remote.labelOf(`x.${label}.previews.net`)).toBeNull();
    expect(remote.originOf(label)).toBe(`https://${label}.previews.net`);
  });
});

describe('headers through a preview', () => {
  it('gives the application no credential of Hive5 or of a proxy in front of it', () => {
    const headers = requestHeadersForApp(
      {
        host: 'p1.previews.net',
        origin: 'https://p1.previews.net',
        referer: 'https://p1.previews.net/a',
        cookie: 'a=1; __Host-hive5_preview=secret; hive5_preview=secret; hive_session=secret; CF_Authorization=secret; b=2',
        authorization: 'Basic c2VjcmV0',
        'x-forwarded-for': '10.0.0.9',
        'cf-access-jwt-assertion': 'secret',
        'x-forwarded-email': 'ada@example.com',
        'x-csrf-token': 'kept',
      },
      5173,
    );
    expect(headers).toEqual({ host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', cookie: 'a=1; b=2', 'x-csrf-token': 'kept' });
  });

  it('keeps cookies and redirects of the application on its own origin', () => {
    const headers = responseHeadersForBrowser(
      {
        location: 'http://127.0.0.1:5173//evil.example/x?y=1',
        'set-cookie': ['a=1; Domain=previews.net; Path=/', 'hive_session=x; Path=/', ' __Host-hive5_preview=x; Path=/', 'hive5_preview; Path=/'],
        'access-control-allow-origin': '*',
        'service-worker-allowed': '/',
        'clear-site-data': '"cookies"',
        'x-frame-options': 'ALLOWALL',
        'content-security-policy': "default-src 'self'",
        'cache-control': 'public, max-age=9999',
      },
      5173,
    );
    expect(headers['set-cookie']).toEqual(['a=1; Path=/']);
    expect(headers['location']).toBe('/evil.example/x?y=1');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['service-worker-allowed']).toBeUndefined();
    expect(headers['clear-site-data']).toBeUndefined();
    expect(headers['content-security-policy']).toBe("default-src 'self', frame-ancestors 'self'");
    expect(headers['cache-control']).toBe('private, no-cache');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('leaves a redirect to another place to the browser', () => {
    for (const location of ['http://127.0.0.1:5432/', 'https://example.com/', '/next']) expect(locationInPreview(location, 5173)).toBe(location);
    expect(locationInPreview('http://localhost:5173/a#b', 5173)).toBe('/a#b');
  });

  it('reads every cookie with the name', () => {
    expect(cookieValues('a=1; a=2; ab=3', 'a')).toEqual(['1', '2']);
  });
});
