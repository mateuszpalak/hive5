import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthTokenResponse, CatalogItemView, TailscaleStatus } from '@hive/contracts';
import { buildApp, type HiveApp } from '../../../app.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/**
 * PLQ-637 (D86, D51): Tailscale is the built-in Marketplace item `app:tailscale`. Only admins
 * install it; without it the routes refuse; uninstalling it disconnects; orgs connected before get
 * the installation on start. No network: fetch is a fake that only answers the OAuth and device calls.
 */

const CLIENT_ID = 'kTestClient1CNTRL';
const CLIENT_SECRET = 'tskey-client-kTestClient1CNTRL-s3cr3tOAuthSecretValue';

let t: TestApp;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;
let calls: string[] = [];

const fakeTailscale = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  calls.push(`${init?.method ?? 'GET'} ${url}`);
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url === 'https://api.tailscale.com/api/v2/oauth/token') return json({ access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600, scope: 'devices:core:read auth_keys' });
  if (url === 'https://api.tailscale.com/api/v2/tailnet/-/devices') return json({ devices: [] });
  throw new Error(`unexpected call: ${url}`);
};

let caller = 0;
async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown, app: HiveApp['app'] = t.app): Promise<{ status: number; body: T }> {
  caller += 1;
  const res = await app.inject({
    method: method as 'GET',
    url,
    headers: t.bearer(token),
    ...(payload !== undefined ? { payload: payload as object } : {}),
    remoteAddress: `10.8.${Math.floor(caller / 250)}.${(caller % 250) + 1}`,
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}
const errorCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const install = (token: string) => api('POST', '/api/marketplace/installations', token, { kind: 'app', slug: 'tailscale' });
const uninstall = (token: string) => api('DELETE', '/api/marketplace/installations/app/tailscale', token);
const connect = () => api<TailscaleStatus>('PUT', '/api/runners/tailscale', admin.token, { kind: 'oauth', clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, authKeys: true });
const status = async () => (await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token)).body;
const rows = async () => (await t.db<{ orgId: string }[]>`SELECT org_id FROM runner_tailscale_integrations`).length;

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners', 'marketplace'] });
  admin = await t.login('ola@example.com', 'Ola'); // first user: org owner
  member = await t.login('piotr@example.com', 'Piotr');
});

afterAll(async () => {
  await t?.close();
});

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', fakeTailscale);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await uninstall(admin.token);
  await t.bus.idle();
  await t.db`DELETE FROM runner_tailscale_integrations`;
});

describe('Tailscale from the Marketplace (PLQ-637)', () => {
  it('is a built-in app listing that only admins install', async () => {
    const item = (await api<{ item: CatalogItemView }>('GET', '/api/marketplace/items/app/tailscale', member.token)).body.item;
    expect(item).toMatchObject({ kind: 'app', slug: 'tailscale', name: 'Tailscale', installable: true, codeAvailable: true, installed: null });

    const refused = await install(member.token);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain('Tailscale');
    expect(await status()).toEqual({ connected: false, installed: false });

    expect((await install(admin.token)).status).toBe(201);
    expect(await status()).toEqual({ connected: false, installed: true });
    // a member cannot turn it off or uninstall it either
    expect((await api('PATCH', '/api/marketplace/installations/app/tailscale', member.token, { enabled: false })).status).toBe(403);
    expect((await uninstall(member.token)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('refuses the routes until it is installed, before calling Tailscale', async () => {
    const put = await connect();
    expect(put.status).toBe(409);
    expect(errorCode(put)).toBe('tailscale_not_installed');
    for (const [method, url, body] of [
      ['GET', '/api/runners/tailscale/devices', undefined],
      ['POST', '/api/runners/tailscale/auth-keys', {}],
      ['POST', '/api/runners/install-command', { tailscale: {} }],
    ] as const) {
      const res = await api(method, url, admin.token, body);
      expect(res.status, `${method} ${url}`).toBe(409);
      expect(errorCode(res), `${method} ${url}`).toBe('tailscale_not_installed');
    }
    // the install command without Tailscale still works, and DELETE never fails
    expect((await api('POST', '/api/runners/install-command', admin.token, {})).status).toBe(201);
    expect((await api('DELETE', '/api/runners/tailscale', admin.token)).status).toBe(204);
    expect(calls).toEqual([]);
    expect(await rows()).toBe(0);
  });

  it('a turned-off installation counts as not installed; the connection is kept', async () => {
    await install(admin.token);
    expect((await connect()).status).toBe(200);
    expect((await api('PATCH', '/api/marketplace/installations/app/tailscale', admin.token, { enabled: false })).status).toBe(200);
    expect(await status()).toEqual({ connected: false, installed: false });
    expect(errorCode(await api('GET', '/api/runners/tailscale/devices', admin.token))).toBe('tailscale_not_installed');
    expect(await rows()).toBe(1);
    await api('PATCH', '/api/marketplace/installations/app/tailscale', admin.token, { enabled: true });
    expect(await status()).toMatchObject({ connected: true, installed: true });
  });

  it('uninstalling disconnects: the sealed secret is deleted and audited', async () => {
    await install(admin.token);
    expect((await connect()).body).toMatchObject({ connected: true, installed: true });
    expect(await rows()).toBe(1);
    expect((await uninstall(admin.token)).status).toBe(200);
    // the routes refuse at once; the secret goes with the uninstall event's listener
    expect(await status()).toEqual({ connected: false, installed: false });
    await t.bus.idle();
    expect(await rows()).toBe(0);
    expect(await status()).toEqual({ connected: false, installed: false });
    const [audit] = await t.db<{ actorKind: string; data: Record<string, unknown> }[]>`
      SELECT actor_kind, data FROM audit_log WHERE action = 'runner.tailscale.disconnected' ORDER BY created_at DESC LIMIT 1`;
    expect(audit).toMatchObject({ actorKind: 'system', data: { reason: 'marketplace.uninstall' } });
  });

  it('orgs connected before get the installation on start, as whoever connected it (idempotent)', async () => {
    await install(admin.token);
    await connect();
    // the state before PLQ-637: a stored connection and no installation
    await t.db`DELETE FROM installations WHERE kind = 'app' AND slug = 'tailscale'`;
    expect(await status()).toEqual({ connected: false, installed: false });

    const installs = async () => (await t.db`SELECT 1 FROM audit_log WHERE action = 'marketplace.install' AND target = 'app:tailscale'`).length;
    const before = await installs();
    const start = () => buildApp({ config: t.config, log: createLogger({ level: 'silent' }), modules: ['runners', 'marketplace'] });
    const restarted = await start();
    try {
      const [row] = await t.db<{ installedBy: string; explicit: boolean; enabled: boolean }[]>`
        SELECT installed_by, explicit, enabled FROM installations WHERE kind = 'app' AND slug = 'tailscale'`;
      expect(row).toEqual({ installedBy: admin.user.id, explicit: true, enabled: true });
      expect((await api<TailscaleStatus>('GET', '/api/runners/tailscale', admin.token, undefined, restarted.app)).body).toMatchObject({ connected: true, installed: true });
    } finally {
      await restarted.close();
    }
    // a second start changes nothing
    const again = await start();
    await again.close();
    expect((await t.db`SELECT 1 FROM installations WHERE kind = 'app' AND slug = 'tailscale'`).length).toBe(1);
    expect(await installs()).toBe(before + 1);
  });
});
