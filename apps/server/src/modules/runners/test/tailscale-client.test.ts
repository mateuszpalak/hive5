import { describe, expect, it } from 'vitest';
import { TAILSCALE_DEVICES_MAX } from '@hive/contracts';
import { scopesAllowAuthKeys, scopesAllowDevices, TailscaleApiError, TailscaleClient, toTailscaleDevice } from '../tailscale.ts';

/** PLQ-532: the Tailscale API client on its own (fake fetch, fake clock; no network, no database). */

const oauth = { kind: 'oauth' as const, clientId: 'kClient1CNTRL', clientSecret: 'tskey-client-kClient1CNTRL-secretsecret' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  let now = 1_000_000;
  const urls: string[] = [];
  const client = new TailscaleClient({
    fetch: () => async (input, init) => {
      urls.push(String(input));
      return handler(String(input), init ?? {});
    },
    now: () => now,
  });
  return { client, urls, advance: (ms: number) => (now += ms) };
}

describe('TailscaleClient', () => {
  it('caches the OAuth token until shortly before it expires', async () => {
    let n = 0;
    const { client, urls, advance } = setup((url) => (url.endsWith('/oauth/token') ? json({ access_token: `t${++n}`, expires_in: 3600 }) : json({ devices: [] })));
    await client.listDevices('org:1', oauth, '-');
    await client.listDevices('org:1', oauth, '-');
    expect(urls.filter((u) => u.endsWith('/oauth/token'))).toHaveLength(1);
    advance(3600_000 - 61_000);
    await client.listDevices('org:1', oauth, '-');
    expect(urls.filter((u) => u.endsWith('/oauth/token'))).toHaveLength(1);
    advance(2_000);
    await client.listDevices('org:1', oauth, '-');
    expect(urls.filter((u) => u.endsWith('/oauth/token'))).toHaveLength(2);
    // other orgs have their own tokens; forget() drops an org's
    await client.listDevices('org:2', oauth, '-');
    expect(urls.filter((u) => u.endsWith('/oauth/token'))).toHaveLength(3);
    client.forget('org');
    await client.listDevices('org:1', oauth, '-');
    expect(urls.filter((u) => u.endsWith('/oauth/token'))).toHaveLength(4);
  });

  it('only calls api.tailscale.com, with the tailnet encoded in the path', async () => {
    const { client, urls } = setup((url) => (url.endsWith('/oauth/token') ? json({ access_token: 't' }) : json({ devices: [] })));
    await client.listDevices('org:1', oauth, 'user@example.com');
    expect(urls).toEqual(['https://api.tailscale.com/api/v2/oauth/token', 'https://api.tailscale.com/api/v2/tailnet/user%40example.com/devices']);
  });

  it('maps statuses and bad answers to failures without the upstream body', async () => {
    const cases: [() => Response, string][] = [
      [() => json({ message: 'secret-echo' }, 401), 'auth'],
      [() => json({ message: 'secret-echo' }, 403), 'forbidden'],
      [() => json({ message: 'secret-echo' }, 404), 'rejected'],
      [() => json({ message: 'secret-echo' }, 429), 'unavailable'],
      [() => json({ message: 'secret-echo' }, 500), 'unavailable'],
      [() => new Response('not json', { status: 200 }), 'unavailable'],
      [() => json({ devices: 'nope' }), 'unavailable'],
      [
        () => {
          throw new TypeError('fetch failed');
        },
        'unavailable',
      ],
    ];
    for (const [answer, failure] of cases) {
      const { client } = setup(answer);
      const err = await client.listDevices('org:1', { kind: 'api_key', apiKey: 'tskey-api-kKey1CNTRL-secretsecret' }, '-').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TailscaleApiError);
      expect((err as TailscaleApiError).failure).toBe(failure);
      expect(String((err as Error).message)).not.toContain('secret');
    }
  });

  it('refuses an answer over the size limit', async () => {
    const { client } = setup(
      () =>
        new Response(
          new ReadableStream({
            start: (c) => {
              c.enqueue(new Uint8Array(5 * 1024 * 1024));
              c.close();
            },
          }),
          { status: 200 },
        ),
    );
    const err = await client.listDevices('org:1', { kind: 'api_key', apiKey: 'tskey-api-kKey1CNTRL-secretsecret' }, '-').catch((e: unknown) => e);
    expect((err as TailscaleApiError).failure).toBe('unavailable');
  });

  it('cuts the device list at the maximum', async () => {
    const devices = Array.from({ length: TAILSCALE_DEVICES_MAX + 5 }, (_, i) => ({ id: `n${i}`, name: `m${i}.tail.ts.net` }));
    const { client } = setup(() => json({ devices }));
    const res = await client.listDevices('org:1', { kind: 'api_key', apiKey: 'tskey-api-kKey1CNTRL-secretsecret' }, '-');
    expect(res.devices).toHaveLength(TAILSCALE_DEVICES_MAX);
    expect(res.truncated).toBe(true);
  });

  it('refuses an auth key answer that is not an auth key', async () => {
    const { client } = setup(() => json({ id: 'k1', key: 'tskey-api-notanauthkey' }));
    const err = await client.createAuthKey('org:1', { kind: 'api_key', apiKey: 'tskey-api-kKey1CNTRL-secretsecret' }, '-', { tags: ['tag:x'], expirySeconds: 3600 }).catch((e: unknown) => e);
    expect((err as TailscaleApiError).failure).toBe('unavailable');
  });
});

describe('Tailscale helpers', () => {
  it('reads scopes', () => {
    expect(scopesAllowDevices(['devices:core:read'])).toBe(true);
    expect(scopesAllowDevices(['devices'])).toBe(true);
    expect(scopesAllowDevices(['auth_keys'])).toBe(false);
    expect(scopesAllowAuthKeys(['auth_keys'])).toBe(true);
    expect(scopesAllowAuthKeys(['auth_keys:read'])).toBe(false);
    expect(scopesAllowAuthKeys(['all'])).toBe(true);
  });

  it('drops control characters and devices without an id', () => {
    expect(toTailscaleDevice({ name: 'x.ts.net' })).toBeNull();
    expect(toTailscaleDevice({ id: 'n1', hostname: 'evil\u001b[31mhost', os: 'linux\n' })).toMatchObject({ id: 'n1', name: 'evil[31mhost', hostname: 'evil[31mhost', os: 'linux', magicDnsName: null });
  });
});
