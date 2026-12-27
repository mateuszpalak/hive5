import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runnerInstallArgsSchema,
  type AuthTokenResponse,
  type RegisterDeviceResponse,
  type RunnerInstallCommandResponse,
  type TailscaleAuthKeyCreated,
  type TailscaleDevicesResponse,
  type TailscaleStatus,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

const CLIENT_ID = 'kTestClient1CNTRL';
const CLIENT_SECRET = 'tskey-client-kTestClient1CNTRL-s3cr3tOAuthSecretValue';
const API_KEY = 'tskey-api-kTestApi1CNTRL-s3cr3tApiKeyValue';
const AUTH_KEY = 'tskey-auth-kNewKey1CNTRL-s3cr3tAuthKeyValue';

interface Call {
  method: string;
  url: string;
  auth: string | null;
  body: string | null;
}

class FakeTailscale {
  calls: Call[] = [];
  scope: string | undefined = 'devices:core:read auth_keys';
  tokens = 0;
  valid = new Set<string>();
  devicesStatus = 200;
  keysStatus = 200;
  deleted: string[] = [];

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    this.calls.push({ method, url, auth: headers.get('authorization'), body });
    if (!url.startsWith('https://api.tailscale.com/')) throw new Error(`unexpected host: ${url}`);
    if (init?.redirect !== 'error') throw new Error('redirects must be refused');
    const path = url.slice('https://api.tailscale.com'.length);
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

    if (path === '/api/v2/oauth/token' && method === 'POST') {
      const form = new URLSearchParams(body ?? '');
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET || form.get('grant_type') !== 'client_credentials') return json(401, { message: 'invalid client' });
      const token = `tok-${++this.tokens}`;
      this.valid.add(token);
      return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, ...(this.scope !== undefined ? { scope: this.scope } : {}) });
    }
    const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (bearer !== API_KEY && !this.valid.has(bearer)) return json(401, { message: 'unauthorized' });
    if (path === '/api/v2/tailnet/-/devices' && method === 'GET') {
      if (this.devicesStatus !== 200) return json(this.devicesStatus, { message: 'no' });
      return json(200, {
        devices: [
          {
            id: '1234',
            nodeId: 'nVps1CNTRL',
            name: 'vps-1.example-a.ts.net',
            hostname: 'vps-1',
            addresses: ['100.101.102.103', 'fd7a:115c:a1e0::1', 'not-an-ip'],
            os: 'linux',
            lastSeen: '2026-12-01T10:00:00Z',
            connectedToControl: true,
            tags: ['tag:hive5-runner', 'bogus'],
            authorized: true,
          },
          { id: '5678', name: 'laptop.example-a.ts.net.', hostname: 'Laptop', addresses: ['100.64.0.2'], os: 'macOS', lastSeen: '0001-01-01T00:00:00Z' },
          { name: 'no-id.example-a.ts.net' },
          'garbage',
        ],
      });
    }
    if (path === '/api/v2/tailnet/-/keys' && method === 'POST') {
      if (this.keysStatus !== 200) return json(this.keysStatus, { message: 'tags not owned' });
      return json(200, { id: 'kNewKey1CNTRL', key: AUTH_KEY, created: '2026-12-01T10:00:00Z', expires: '2026-12-01T11:00:00Z' });
    }
    if (path.startsWith('/api/v2/tailnet/-/keys/') && method === 'DELETE') {
      this.deleted.push(path.split('/').at(-1)!);
      return new Response(null, { status: 200 });
    }
    return json(404, { message: 'not found' });
  };
}

let t: TestApp;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;
let ts: FakeTailscale;

let caller = 0;
async function api<T = unknown>(method: string, url: string, token: string | null, payload?: unknown): Promise<{ status: number; body: T; raw: string; headers: Record<string, unknown> }> {
  caller += 1;
  const res = await t.app.inject({
    method: method as 'GET',
    url,
    headers: token ? t.bearer(token) : {},
    ...(payload !== undefined ? { payload: payload as object } : {}),
    remoteAddress: `10.9.${Math.floor(caller / 250)}.${(caller % 250) + 1}`,
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T, raw: res.body, headers: res.headers };
}

const errorCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const connectOAuth = (extra: object = {}) => api<TailscaleStatus>('PUT', '/api/runners/tailscale', admin.token, { kind: 'oauth', clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, ...extra });

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners', 'marketplace', 'tailscale'] });
  admin = await t.login('ola@example.com', 'Ola');
  member = await t.login('piotr@example.com', 'Piotr');
  expect((await api('POST', '/api/marketplace/installations', admin.token, { kind: 'app', slug: 'tailscale' })).status).toBe(201);
});

afterAll(async () => {
  await t?.close();
});

beforeEach(() => {
  ts = new FakeTailscale();
  vi.stubGlobal('fetch', ts.fetch);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await api('DELETE', '/api/runners/tailscale', admin.token);
});

describe('Tailscale integration', () => {
  it('is off by default and only for admins', async () => {
    expect((await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token)).body).toEqual({ connected: false, installed: true });
    for (const [method, url] of [
      ['GET', '/api/runners/tailscale'],
      ['PUT', '/api/runners/tailscale'],
      ['DELETE', '/api/runners/tailscale'],
      ['GET', '/api/runners/tailscale/devices'],
      ['POST', '/api/runners/tailscale/auth-keys'],
      ['POST', '/api/runners/install-command'],
    ] as const) {
      expect((await api(method, url, member.token, method === 'GET' || method === 'DELETE' ? undefined : {})).status, `${method} ${url} member`).toBe(403);
      expect((await api(method, url, null, method === 'GET' || method === 'DELETE' ? undefined : {})).status, `${method} ${url} anonymous`).toBe(401);
    }
    const devices = await api('GET', '/api/runners/tailscale/devices', admin.token);
    expect(devices.status).toBe(409);
    expect(errorCode(devices)).toBe('tailscale_not_connected');
    expect(errorCode(await api('POST', '/api/runners/tailscale/auth-keys', admin.token, {}))).toBe('tailscale_not_connected');
    expect(ts.calls).toEqual([]);
  });

  it('connects with an OAuth client, stores the secret sealed and never returns it', async () => {
    const res = await connectOAuth({ authKeys: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      connected: true,
      authKind: 'oauth',
      tailnet: '-',
      scopes: ['devices:core:read', 'auth_keys'],
      capabilities: ['devices:read', 'auth_keys'],
      secretReadable: true,
      connectedBy: admin.user.id,
    });
    expect(res.raw).not.toContain(CLIENT_SECRET);
    expect(ts.calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST https://api.tailscale.com/api/v2/oauth/token', 'GET https://api.tailscale.com/api/v2/tailnet/-/devices']);

    const stored = JSON.stringify(await t.db`SELECT * FROM runner_tailscale_integrations`);
    expect(stored).not.toContain(CLIENT_SECRET);
    expect(stored).not.toContain(CLIENT_SECRET.slice(13));
    expect(stored).not.toContain(CLIENT_ID);
    const audit = JSON.stringify(await t.db`SELECT * FROM audit_log WHERE action LIKE 'runner.tailscale.%'`);
    expect(audit).toContain('runner.tailscale.connected');
    expect(audit).not.toContain(CLIENT_SECRET.slice(13));

    const status = await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token);
    expect(status.body).toMatchObject({ connected: true, authKind: 'oauth' });
    expect(status.raw).not.toContain(CLIENT_SECRET);
  });

  it('validates the body before calling Tailscale', async () => {
    for (const body of [
      { kind: 'api_key', apiKey: CLIENT_SECRET },
      { kind: 'oauth', clientId: CLIENT_ID, clientSecret: API_KEY },
      { kind: 'api_key', apiKey: API_KEY, tailnet: '../../keys' },
      { kind: 'api_key', apiKey: API_KEY, apiBase: 'https://evil.example' },
      { kind: 'password', password: 'x' },
    ]) {
      const res = await api('PUT', '/api/runners/tailscale', admin.token, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.raw).not.toContain('s3cr3t');
    }
    expect(ts.calls).toEqual([]);
  });

  it('refuses credentials Tailscale rejects and stores nothing', async () => {
    const res = await api('PUT', '/api/runners/tailscale', admin.token, { kind: 'oauth', clientId: CLIENT_ID, clientSecret: 'tskey-client-kTestClient1CNTRL-wrongwrongwrong' });
    expect(res.status).toBe(422);
    expect(errorCode(res)).toBe('tailscale_auth_failed');
    expect(res.raw).not.toContain('wrongwrong');
    expect((await t.db`SELECT 1 FROM runner_tailscale_integrations`).length).toBe(0);
  });

  it('refuses auth keys when the OAuth client lacks the auth_keys scope', async () => {
    ts.scope = 'devices:core:read';
    const res = await connectOAuth({ authKeys: true });
    expect(res.status).toBe(422);
    expect(errorCode(res)).toBe('tailscale_scope_missing');
    const without = await connectOAuth();
    expect(without.body).toMatchObject({ connected: true, capabilities: ['devices:read'], scopes: ['devices:core:read'] });
  });

  it('reports a missing devices scope and an unavailable Tailscale with closed codes', async () => {
    ts.devicesStatus = 403;
    const forbidden = await connectOAuth();
    expect(forbidden.status).toBe(422);
    expect(errorCode(forbidden)).toBe('tailscale_scope_missing');
    ts.devicesStatus = 503;
    const down = await connectOAuth();
    expect(down.status).toBe(502);
    expect(errorCode(down)).toBe('tailscale_unavailable');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(errorCode(await connectOAuth())).toBe('tailscale_unavailable');
  });

  it('lists the devices, bounded and validated, with the OAuth token cached', async () => {
    await connectOAuth();
    ts.calls = [];
    const res = await api<TailscaleDevicesResponse>('GET', '/api/runners/tailscale/devices', admin.token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      truncated: false,
      devices: [
        {
          id: 'nVps1CNTRL',
          name: 'vps-1',
          magicDnsName: 'vps-1.example-a.ts.net',
          hostname: 'vps-1',
          addresses: ['100.101.102.103', 'fd7a:115c:a1e0::1'],
          os: 'linux',
          online: true,
          lastSeen: '2026-12-01T10:00:00.000Z',
          tags: ['tag:hive5-runner'],
          authorized: true,
        },
        { id: '5678', name: 'laptop', magicDnsName: 'laptop.example-a.ts.net', hostname: 'Laptop', addresses: ['100.64.0.2'], os: 'macOS', online: null, lastSeen: null, tags: [], authorized: null },
      ],
    });
    await api('GET', '/api/runners/tailscale/devices', admin.token);
    expect(ts.calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(1);

    ts.valid.clear();
    ts.calls = [];
    expect((await api('GET', '/api/runners/tailscale/devices', admin.token)).status).toBe(200);
    expect(ts.calls.map((c) => c.url.split('/api/v2/')[1])).toEqual(['tailnet/-/devices', 'oauth/token', 'tailnet/-/devices']);
  });

  it('works with an API key', async () => {
    const res = await api<TailscaleStatus>('PUT', '/api/runners/tailscale', admin.token, { kind: 'api_key', apiKey: API_KEY, authKeys: true });
    expect(res.body).toMatchObject({ connected: true, authKind: 'api_key', scopes: [], capabilities: ['devices:read', 'auth_keys'] });
    expect(ts.calls.every((c) => c.auth === `Bearer ${API_KEY}`)).toBe(true);
    expect((await api<TailscaleDevicesResponse>('GET', '/api/runners/tailscale/devices', admin.token)).body.devices).toHaveLength(2);
  });

  it('mints a one-time, pre-authorized, tagged auth key that is returned once and stored nowhere', async () => {
    await connectOAuth({ authKeys: true });
    const bad = await api('POST', '/api/runners/tailscale/auth-keys', admin.token, { tags: ['hive5-runner'] });
    expect(bad.status).toBe(400);
    ts.calls = [];
    const res = await api<TailscaleAuthKeyCreated>('POST', '/api/runners/tailscale/auth-keys', admin.token, { tags: ['tag:hive5-runner', 'tag:eu'], expiryMinutes: 30 });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      id: 'kNewKey1CNTRL',
      key: AUTH_KEY,
      tags: ['tag:hive5-runner', 'tag:eu'],
      expiresAt: '2026-12-01T11:00:00.000Z',
      reusable: false,
      ephemeral: false,
      preauthorized: true,
    });
    const sent = JSON.parse(ts.calls.find((c) => c.url.endsWith('/keys'))!.body!);
    expect(sent).toEqual({
      capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: ['tag:hive5-runner', 'tag:eu'] } } },
      expirySeconds: 1800,
      description: 'Hive5 runner',
    });
    const everywhere = JSON.stringify([await t.db`SELECT * FROM runner_tailscale_integrations`, await t.db`SELECT * FROM audit_log`]);
    expect(everywhere).not.toContain(AUTH_KEY);
    expect(everywhere).toContain('runner.tailscale.auth_key_created');
  });

  it('refuses auth keys when they are not enabled or Tailscale refuses the tags', async () => {
    await connectOAuth();
    const off = await api('POST', '/api/runners/tailscale/auth-keys', admin.token, {});
    expect(off.status).toBe(409);
    expect(errorCode(off)).toBe('tailscale_scope_missing');
    await connectOAuth({ authKeys: true });
    ts.keysStatus = 403;
    const refused = await api('POST', '/api/runners/tailscale/auth-keys', admin.token, {});
    expect(refused.status).toBe(422);
    expect(errorCode(refused)).toBe('tailscale_scope_missing');
  });

  it('treats a secret it cannot open as not connected', async () => {
    await connectOAuth();
    await t.db`UPDATE runner_tailscale_integrations SET secret_enc = 'AAAA.BBBB.CCCC'`;
    expect((await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token)).body).toMatchObject({ connected: true, secretReadable: false });
    const res = await api('GET', '/api/runners/tailscale/devices', admin.token);
    expect(res.status).toBe(409);
    expect(errorCode(res)).toBe('tailscale_not_connected');
  });

  it('disconnects', async () => {
    await connectOAuth();
    expect((await api('DELETE', '/api/runners/tailscale', admin.token)).status).toBe(204);
    expect((await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token)).body).toEqual({ connected: false, installed: true });
    expect((await t.db`SELECT 1 FROM runner_tailscale_integrations`).length).toBe(0);
  });
});

describe('runner install command', () => {
  it('returns a command and args with a new one-time pairing token that pairs a device', async () => {
    const res = await api<RunnerInstallCommandResponse>('POST', '/api/runners/install-command', admin.token, { name: 'Build VPS' });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { command, args, pairingToken, tailscaleAuthKey, scriptUrl } = res.body;
    expect(runnerInstallArgsSchema.parse(args)).toEqual(args);
    expect(args).toMatchObject({ serverUrl: 'http://localhost:3560', name: 'Build VPS' });
    expect(args.tailscaleAuthKey).toBeUndefined();
    expect(tailscaleAuthKey).toBeNull();
    expect(scriptUrl).toBe('https://hive5.run/runner.sh');
    expect(command).toBe(
      `curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf '%s\\n' ${args.pairingToken} | sudo sh runner.sh --server http://localhost:3560 --name 'Build VPS' --token-stdin`,
    );
    expect(pairingToken).toMatchObject({ scope: 'runner', name: 'Build VPS', status: 'active', createdBy: admin.user.id });
    expect(pairingToken).not.toHaveProperty('token');

    const [audit] = await t.db<{ data: Record<string, unknown> }[]>`SELECT data FROM audit_log WHERE action = 'runner.pairing_token.created' AND target = ${pairingToken.id}`;
    expect(audit!.data).toMatchObject({ via: 'install_command' });

    const redeem = await t.app.inject({
      method: 'POST',
      url: '/api/runners/pairing-tokens/redeem',
      headers: { authorization: `Bearer ${args.pairingToken}` },
      payload: { name: 'vps-host', os: 'Linux' },
      remoteAddress: '10.1.0.1',
    });
    expect(redeem.statusCode).toBe(201);
    expect((redeem.json() as RegisterDeviceResponse).device.name).toBe('Build VPS');
  });

  it('adds a Tailscale auth key and a server URL from the tailnet', async () => {
    await connectOAuth({ authKeys: true });
    const res = await api<RunnerInstallCommandResponse>('POST', '/api/runners/install-command', admin.token, { serverUrl: 'https://hive.example-a.ts.net/', tailscale: {} });
    expect(res.status).toBe(201);
    expect(res.body.args).toMatchObject({ serverUrl: 'https://hive.example-a.ts.net', tailscaleAuthKey: AUTH_KEY });
    expect(res.body.tailscaleAuthKey).toEqual({ id: 'kNewKey1CNTRL', tags: ['tag:hive5-runner'], expiresAt: '2026-12-01T11:00:00.000Z', reusable: false, ephemeral: false, preauthorized: true });
    expect(res.body.command).toContain(` ${AUTH_KEY} | sudo sh runner.sh --server https://hive.example-a.ts.net --token-stdin --tailscale-auth-key-stdin`);
    expect(JSON.stringify(await t.db`SELECT * FROM audit_log`)).not.toContain(AUTH_KEY);
  });

  it('creates no pairing token when Tailscale refuses the auth key', async () => {
    await connectOAuth({ authKeys: true });
    ts.keysStatus = 400;
    const before = (await t.db`SELECT 1 FROM runner_pairing_tokens`).length;
    const res = await api('POST', '/api/runners/install-command', admin.token, { tailscale: { tags: ['tag:other'] } });
    expect(res.status).toBe(422);
    expect(errorCode(res)).toBe('tailscale_scope_missing');
    expect((await t.db`SELECT 1 FROM runner_pairing_tokens`).length).toBe(before);
    await api('DELETE', '/api/runners/tailscale', admin.token);
    expect(errorCode(await api('POST', '/api/runners/install-command', admin.token, { tailscale: {} }))).toBe('tailscale_not_connected');
  });

  it('validates the body', async () => {
    for (const body of [{ serverUrl: 'https://hive.example.com/$(id)' }, { serverUrl: 'file:///etc/passwd' }, { name: "x'; rm -rf /" }, { ttlMinutes: 61 }, { token: 'hive_rpt_x' }]) {
      expect((await api('POST', '/api/runners/install-command', admin.token, body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('the tailscale module switch (D86, D98)', () => {
  const toggle = async (enabled: boolean) => {
    const me = await api<{ orgs: { id: string }[] }>('GET', '/api/me', admin.token);
    const res = await api('PUT', `/api/orgs/${me.body.orgs[0]!.id}/modules/tailscale`, admin.token, { enabled });
    expect(res.status).toBe(200);
  };

  it('answers module_off while off, keeps the connection and works again when on', async () => {
    await connectOAuth({ authKeys: true });
    await toggle(false);
    try {
      for (const [method, url] of [
        ['GET', '/api/runners/tailscale'],
        ['PUT', '/api/runners/tailscale'],
        ['DELETE', '/api/runners/tailscale'],
        ['GET', '/api/runners/tailscale/devices'],
        ['POST', '/api/runners/tailscale/auth-keys'],
      ] as const) {
        const res = await api(method, url, admin.token, method === 'GET' || method === 'DELETE' ? undefined : {});
        expect(res.status, `${method} ${url}`).toBe(404);
        expect(errorCode(res), `${method} ${url}`).toBe('module_off');
      }
      const withKey = await api('POST', '/api/runners/install-command', admin.token, { tailscale: {} });
      expect(withKey.status).toBe(404);
      expect(errorCode(withKey)).toBe('module_off');
      expect((await api('POST', '/api/runners/install-command', admin.token, {})).status).toBe(201);
      expect((await t.db`SELECT 1 FROM runner_tailscale_integrations`).length).toBe(1);
    } finally {
      await toggle(true);
    }
    expect((await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token)).body).toMatchObject({ connected: true, installed: true });
  });
});
