import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Id, ProviderAccountStatus, ProviderLimits, RegisterDeviceResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { accountFromDevices } from '../providers.ts';

class FakeDevice {
  ws!: WebSocket;
  readonly base: string;
  constructor(base: string) {
    this.base = base;
  }
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${this.base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'Linux', protocol: 2, features, activeRuns: [] }));
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function startApp(env: Record<string, string>): Promise<{ t: TestApp; base: string }> {
  const t = await createTestApp({ modules: ['agents', 'runners', 'dashboard'], env: { HIVE_AGENT_RUNTIME: 'sdk', HIVE_DASHBOARD_BACKGROUND: '0', ...env } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  return { t, base: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}` };
}

let pluginsDir: string;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
});

const window5h = (usedPercent: number): ProviderLimits => ({
  provider: 'claude',
  windows: [{ id: 'five_hour', label: 'Session (5 hours)', usedPercent, resetsAt: '2030-01-01T00:00:00.000Z' }],
  fetchedAt: new Date().toISOString(),
  stale: false,
});

describe('accountFromDevices', () => {
  const at = '2026-12-03T20:00:00.000Z';
  const dev = (loggedIn: boolean | null, extra = {}) => ({ deviceId: crypto.randomUUID(), name: 'Laptop', online: true, loggedIn, checkedAt: at, ...extra });
  it('a signed-in device answers, with its account', () => {
    expect(accountFromDevices('claude', [dev(false), dev(true, { account: { email: 'a@b.c' } })], at)).toMatchObject({ connected: true, account: { email: 'a@b.c' }, source: 'devices' });
  });
  it('a device that never reported counts (it checks its own login when the run starts)', () => {
    expect(accountFromDevices('claude', [dev(null)], at).connected).toBe(true);
  });
  it('no device, or only signed-out ones: not connected', () => {
    expect(accountFromDevices('claude', [], at)).toMatchObject({ connected: false, devices: [] });
    expect(accountFromDevices('claude', [dev(false)], at).connected).toBe(false);
  });
});

describe('without the transitional server mode (default)', () => {
  let t: TestApp;
  let base: string;
  let ala: AuthTokenResponse;
  let bob: AuthTokenResponse;
  let orgId: Id;
  const devices: FakeDevice[] = [];

  beforeAll(async () => {
    ({ t, base } = await startApp({ HIVE_PLUGINS_DIR: pluginsDir, HIVE_LEGACY_SERVER_RUNTIME: '0' }));
    ala = await t.login('ala@provider-logins.test', 'Ala');
    bob = await t.login('bob@provider-logins.test', 'Bob');
    orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  });

  afterAll(async () => {
    for (const d of devices) await d.close();
    await t?.close();
  });

  const api = async <T>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };
  const status = async (who: AuthTokenResponse) => (await api<{ status: ProviderAccountStatus }>('GET', '/api/agents/providers/claude/status', who.token)).body.status;
  const device = async (owner: AuthTokenResponse, name: string, features: string[]): Promise<{ fake: FakeDevice; id: Id }> => {
    const res = await t.app.inject({ method: 'POST', url: '/api/runners/devices', headers: t.bearer(owner.token), payload: { name, os: 'Linux' } });
    expect(res.statusCode).toBe(201);
    const paired = res.json<RegisterDeviceResponse>();
    const fake = new FakeDevice(base);
    devices.push(fake);
    await fake.connect(paired.token, features);
    await waitFor(() => t.services.optional('runners')!.supportsFeature(paired.device.id, 'seq'));
    return { fake, id: paired.device.id };
  };
  const serverLoginDir = (userId: Id) => join(t.config.dataDir, 'users', userId, 'claude');

  it('no device: not connected, and the server login is neither offered nor asked', async () => {
    fakeState().connected = true;
    const s = await status(ala);
    expect(s).toMatchObject({ connected: false, source: 'devices', devices: [], serverLogin: { stored: false, allowed: false } });
    expect(s.error).toBeUndefined();
  });

  it('refuses signing in on the server', async () => {
    const start = await api<{ error: { code: string } }>('POST', '/api/agents/providers/claude/login', ala.token);
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('server_login_disabled');
    const complete = await api<{ error: { code: string } }>('POST', '/api/agents/providers/claude/login/complete', ala.token, { loginId: 'x', code: 'ok#state' });
    expect(complete.status).toBe(409);
    expect(complete.body.error.code).toBe('server_login_disabled');
  });

  it('reads no limits from a server login: only what device runs pushed', async () => {
    const limits = await api<{ limits: ProviderLimits }>('GET', '/api/agents/providers/claude/limits?force=1', ala.token);
    expect(limits.status).toBe(200);
    expect(limits.body.limits.windows).toEqual([]);
  });

  it('"has an account" comes from the device report (feature provider_status)', async () => {
    const { fake, id } = await device(ala, 'Ala laptop', ['seq', 'resume', 'provider_status']);
    expect((await status(ala)).devices).toEqual([expect.objectContaining({ deviceId: id, name: 'Ala laptop', online: true, loggedIn: null })]);
    expect((await status(ala)).connected).toBe(true);

    fake.send({ t: 'device.providers', providers: [{ id: 'claude', loggedIn: false }] });
    await waitFor(async () => (await status(ala)).devices?.[0]?.loggedIn === false);
    expect((await status(ala)).connected).toBe(false);

    fake.send({ t: 'device.providers', providers: [{ id: 'claude', loggedIn: true, email: 'ala@example.com', plan: 'max' }] });
    const s = await waitFor(async () => {
      const now = await status(ala);
      return now.connected ? now : null;
    });
    expect(s).toMatchObject({ connected: true, account: { email: 'ala@example.com', plan: 'max' }, source: 'devices' });
    expect(s.devices![0]).toMatchObject({ loggedIn: true, checkedAt: expect.any(String) });

    expect(await status(bob)).toMatchObject({ connected: false, devices: [] });

    await fake.close();
    await waitFor(async () => (await status(ala)).devices?.[0]?.online === false);
    expect((await status(ala)).connected).toBe(true);
  });

  it('ignores the report of a device that did not announce provider_status', async () => {
    const { fake } = await device(bob, 'Bob laptop', ['seq', 'resume']);
    fake.send({ t: 'device.providers', providers: [{ id: 'claude', loggedIn: false }] });
    await new Promise((r) => setTimeout(r, 200));
    expect((await status(bob)).devices).toEqual([expect.objectContaining({ name: 'Bob laptop', loggedIn: null })]);
  });

  it('limits pushed by a device run say which device they came from', async () => {
    const providers = t.services.optional('providers')!;
    const [dev] = await t.db<{ id: Id }[]>`SELECT id FROM runner_devices WHERE owner_id = ${ala.user.id} AND name = 'Ala laptop'`;
    const agent = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Limits agent', role: 'r', instructions: 'i' });
    expect(agent.status).toBe(201);
    const [run] = await t.db<{ id: Id }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, runner)
      VALUES (${agent.body.agent.id}, ${orgId}, ${ala.user.id}, 'x', 'claude', ${`device:${dev!.id}`}) RETURNING id`;
    await providers.recordLimits(ala.user.id, 'claude', { ...window5h(41), origin: { kind: 'server' } }, { runId: run!.id });
    const limits = await api<{ limits: ProviderLimits }>('GET', '/api/agents/providers/claude/limits', ala.token);
    expect(limits.body.limits).toMatchObject({ windows: [{ id: 'five_hour', usedPercent: 41 }], origin: { kind: 'device', deviceId: dev!.id, deviceName: 'Ala laptop' } });
    expect((await providers.latestLimits([ala.user.id], 'claude')).get(ala.user.id)?.origin).toMatchObject({ kind: 'device', deviceName: 'Ala laptop' });
    const dash = await api<{ limits: ProviderLimits | null }>('GET', '/api/dashboard', ala.token);
    expect(dash.body.limits).toMatchObject({ windows: [{ usedPercent: 41 }], origin: { kind: 'device', deviceName: 'Ala laptop' } });
    expect((await api<{ limits: ProviderLimits | null }>('GET', '/api/dashboard', bob.token)).body.limits).toBeNull();
  });

  it('D129: a device reads its own plan limits (feature provider_limits), with a reading time per window', async () => {
    const { fake, id } = await device(ala, 'Ala limits laptop', ['seq', 'resume', 'provider_status', 'provider_limits']);
    fake.send({ t: 'device.providers', providers: [{ id: 'claude', loggedIn: true, email: 'ala@limits.example' }] });
    await waitFor(async () => (await status(ala)).devices?.find((x) => x.deviceId === id)?.account?.email === 'ala@limits.example');
    const read = '2026-12-17T10:00:00.000Z';
    fake.send({
      t: 'device.limits',
      provider: 'claude',
      limits: {
        provider: 'claude',
        fetchedAt: read,
        stale: false,
        windows: [
          { id: 'five_hour', label: 'Session (5 hours)', usedPercent: 63, resetsAt: '2026-12-17T12:00:00.000Z' },
          { id: 'seven_day', label: 'Week (all models)', usedPercent: 21, resetsAt: null },
        ],
      },
    });
    const limits = await waitFor(async () => {
      const r = await api<{ limits: ProviderLimits }>('GET', `/api/agents/providers/claude/limits?deviceId=${id}`, ala.token);
      return r.body.limits.windows.some((w) => w.id === 'five_hour' && w.usedPercent === 63) ? r.body.limits : null;
    });
    expect(limits).toMatchObject({ fetchedAt: read, origin: { kind: 'device', deviceId: id, deviceName: 'Ala limits laptop' } });
    expect(limits.windows.map((w) => [w.id, w.usedPercent, w.fetchedAt])).toEqual([
      ['five_hour', 63, read],
      ['seven_day', 21, read],
    ]);
    await fake.close();
  });

  it('ignores the limits of a device that did not announce provider_limits', async () => {
    const { fake, id } = await device(bob, 'Bob old laptop', ['seq', 'resume', 'provider_status']);
    fake.send({
      t: 'device.limits',
      provider: 'claude',
      limits: { provider: 'claude', fetchedAt: '2026-12-17T10:00:00.000Z', stale: false, windows: [{ id: 'five_hour', label: 'S', usedPercent: 5, resetsAt: null }] },
    });
    await new Promise((r) => setTimeout(r, 200));
    const r = await api<{ limits: ProviderLimits }>('GET', `/api/agents/providers/claude/limits?deviceId=${id}`, bob.token);
    expect(r.body.limits.windows).toEqual([]);
    await fake.close();
  });

  it("PLQ-619 (D85): limits of different Claude accounts on one person's devices never mix", async () => {
    const providers = t.services.optional('providers')!;
    const signedIn = async (name: string, email: string) => {
      const d = await device(ala, name, ['seq', 'resume', 'provider_status']);
      d.fake.send({ t: 'device.providers', providers: [{ id: 'claude', loggedIn: true, email }] });
      await waitFor(async () => (await status(ala)).devices?.find((x) => x.deviceId === d.id)?.account?.email === email);
      return d;
    };
    const work = await signedIn('Ala work', 'ala@work.example');
    const home = await signedIn('Ala home', 'ala@home.example');
    const sameAsWork = await signedIn('Ala tablet', 'Ala@Work.example');
    const agent = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Two accounts agent', role: 'r', instructions: 'i' });
    const runOn = async (deviceId: Id) => {
      const [run] = await t.db<{ id: Id }[]>`
        INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, runner)
        VALUES (${agent.body.agent.id}, ${orgId}, ${ala.user.id}, 'x', 'claude', ${`device:${deviceId}`}) RETURNING id`;
      return run!.id;
    };
    const fiveHour = (l: ProviderLimits | undefined) => l?.windows.find((w) => w.id === 'five_hour')?.usedPercent;
    const scoped = async (scope: { runId?: Id; deviceId?: Id }) => fiveHour((await providers.latestLimits([ala.user.id], 'claude', scope)).get(ala.user.id));

    await t.db`DELETE FROM provider_limit_snapshots WHERE user_id = ${ala.user.id}`;
    await t.db`INSERT INTO provider_limit_snapshots (user_id, provider, account_key, limits, source) VALUES (${ala.user.id}, 'claude', '', ${t.db.json(window5h(50) as never)}, 'push')`;
    expect(await scoped({ deviceId: home.id })).toBe(50);

    const workRun = await runOn(work.id);
    await providers.recordLimits(ala.user.id, 'claude', window5h(97), { runId: workRun });
    const homeRun = await runOn(home.id);
    await providers.recordLimits(ala.user.id, 'claude', { ...window5h(12), windows: [] }, { runId: homeRun });

    expect(await scoped({ runId: workRun })).toBe(97);
    expect(await scoped({ runId: homeRun })).toBeUndefined();
    await providers.recordLimits(ala.user.id, 'claude', window5h(12), { runId: homeRun });
    expect(await scoped({ runId: homeRun })).toBe(12);
    expect(await scoped({ deviceId: home.id })).toBe(12);
    expect(await scoped({ deviceId: sameAsWork.id })).toBe(97);
    expect((await t.db`SELECT 1 FROM provider_limit_snapshots WHERE user_id = ${ala.user.id} AND account_key = ''`).length).toBe(0);
    const keys = await t.db<{ accountKey: string }[]>`SELECT account_key FROM provider_limit_snapshots WHERE user_id = ${ala.user.id} ORDER BY account_key`;
    expect(keys.map((k) => k.accountKey)).toEqual(['email:ala@home.example', 'email:ala@work.example']);
    expect(fiveHour((await providers.latestLimits([ala.user.id], 'claude')).get(ala.user.id))).toBe(12);
    const viaRoute = async (who: AuthTokenResponse, deviceId: string) =>
      fiveHour((await api<{ limits: ProviderLimits }>('GET', `/api/agents/providers/claude/limits?deviceId=${deviceId}`, who.token)).body.limits);
    expect(await viaRoute(ala, work.id)).toBe(97);
    expect(await viaRoute(ala, home.id)).toBe(12);
    expect(await viaRoute(bob, work.id)).toBeUndefined();
    expect((await api('GET', '/api/agents/providers/claude/limits?deviceId=not-a-uuid', ala.token)).status).toBe(400);
    await Promise.all([work.fake.close(), home.fake.close(), sameAsWork.fake.close()]);
  });

  it('a stored server login is shown as deprecated and removed only on request', async () => {
    await mkdir(serverLoginDir(ala.user.id), { recursive: true });
    await writeFile(join(serverLoginDir(ala.user.id), '.credentials.json'), '{"fake":true}');
    expect((await status(ala)).serverLogin).toEqual({ stored: true, allowed: false });
    expect(existsSync(serverLoginDir(ala.user.id))).toBe(true);

    const before = fakeState().loggedOut.length;
    const removed = await api<{ removed: boolean; status: ProviderAccountStatus }>('DELETE', '/api/agents/providers/claude/server-login', ala.token);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ removed: true, status: { serverLogin: { stored: false } } });
    expect(existsSync(serverLoginDir(ala.user.id))).toBe(false);
    expect(fakeState().loggedOut.length).toBe(before);

    const again = await api<{ removed: boolean }>('DELETE', '/api/agents/providers/claude/server-login', ala.token);
    expect(again.body.removed).toBe(false);
  });

  it('admins see and remove the server logins of every member', async () => {
    await mkdir(serverLoginDir(bob.user.id), { recursive: true });
    await writeFile(join(serverLoginDir(bob.user.id), '.credentials.json'), '{"fake":true}');
    expect((await t.identity.listOrgs(bob.user.id)).map((o) => o.id)).toEqual([orgId]);
    const admin = ala;

    expect((await api('GET', '/api/agents/providers/server-logins', bob.token)).status).toBe(403);
    const list = await api<{ serverLogins: { provider: string; members: number }[] }>('GET', '/api/agents/providers/server-logins', admin.token);
    expect(list.body.serverLogins).toEqual([{ provider: 'claude', members: 1 }]);
    expect((await api('DELETE', '/api/agents/providers/server-logins', bob.token)).status).toBe(403);
    const removed = await api<{ removed: number; serverLogins: { provider: string; members: number }[] }>('DELETE', '/api/agents/providers/server-logins', admin.token);
    expect(removed.body).toEqual({ removed: 1, serverLogins: [{ provider: 'claude', members: 0 }] });
    expect(existsSync(serverLoginDir(bob.user.id))).toBe(false);
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE action = 'provider.server_logins_removed' AND org_id = ${orgId}`;
    expect(audit).toHaveLength(1);
  });
});

describe('with the transitional server mode (HIVE_LEGACY_SERVER_RUNTIME=1)', () => {
  let t: TestApp;
  let ala: AuthTokenResponse;

  beforeAll(async () => {
    ({ t } = await startApp({ HIVE_PLUGINS_DIR: pluginsDir, HIVE_LEGACY_SERVER_RUNTIME: '1' }));
    ala = await t.login('ala@provider-logins-legacy.test', 'Ala');
  });

  afterAll(async () => {
    await t?.close();
  });

  const api = async <T>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };

  it('signs in on the server, reads limits there and removes the login (today behaviour)', async () => {
    fakeState().connected = false;
    const s0 = await api<{ status: ProviderAccountStatus }>('GET', '/api/agents/providers/claude/status', ala.token);
    expect(s0.body.status).toMatchObject({ connected: false, source: 'server', serverLogin: { allowed: true } });

    const start = await api<{ login: { loginId: string; url: string } }>('POST', '/api/agents/providers/claude/login', ala.token);
    expect(start.body.login.url).toMatch(/^https:\/\/claude\.ai/);
    const bad = await api<{ error: { code: string; message: string } }>('POST', '/api/agents/providers/claude/login/complete', ala.token, { loginId: start.body.login.loginId, code: 'bad' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'provider_refused', message: 'The code was refused' });
    const changed = t.bus.waitFor('agent.provider.changed', (p) => p.userId === ala.user.id);
    const ok = await api<{ status: { connected: boolean } }>('POST', '/api/agents/providers/claude/login/complete', ala.token, { loginId: start.body.login.loginId, code: 'ok#state' });
    expect(ok.body.status.connected).toBe(true);
    await changed;

    const limits = await api<{ limits: ProviderLimits }>('GET', '/api/agents/providers/claude/limits?force=1', ala.token);
    expect(limits.body.limits).toMatchObject({ windows: [{ id: 'five_hour', usedPercent: 37 }], origin: { kind: 'server' } });

    const out = await api<{ status: { connected: boolean } }>('POST', '/api/agents/providers/claude/logout', ala.token);
    expect(out.body.status.connected).toBe(false);
    expect(fakeState().loggedOut).toContain(ala.user.id);
  });

  it('never deletes a stored server login on its own', async () => {
    const dir = join(t.config.dataDir, 'users', ala.user.id, 'claude');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '.credentials.json'), '{"fake":true}');
    await api('GET', '/api/agents/providers/claude/status', ala.token);
    await api('GET', '/api/agents/providers/claude/limits', ala.token);
    expect(existsSync(join(dir, '.credentials.json'))).toBe(true);
    const s = await api<{ status: ProviderAccountStatus }>('GET', '/api/agents/providers/claude/status', ala.token);
    expect(s.body.status.serverLogin).toEqual({ stored: true, allowed: true });
  });
});
