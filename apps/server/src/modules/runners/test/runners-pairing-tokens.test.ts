import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, RegisterDeviceResponse, RunnerPairingTokenCreated, RunnerPairingTokensResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/** PLQ-506: one-time runner pairing tokens (non-interactive pairing of a VPS, runner.sh). */

let t: TestApp;
let base: string;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;

async function api<T = unknown>(
  method: string,
  url: string,
  token: string | null,
  payload?: unknown,
  headers: Record<string, string> = {},
  remoteAddress?: string,
): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({
    method: method as 'GET',
    url,
    headers: { ...(token ? t.bearer(token) : {}), ...headers },
    ...(payload !== undefined ? { payload: payload as object } : {}),
    ...(remoteAddress ? { remoteAddress } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const mint = (body: object = {}, who = admin) => api<RunnerPairingTokenCreated>('POST', '/api/runners/pairing-tokens', who.token, body);
// redeem is rate limited per IP (10/min): each call comes from its own address here
let machine = 0;
const redeem = (token: string, body: object = { name: 'vps-1', os: 'Linux', runnerVersion: '0.2.0' }) =>
  api<RegisterDeviceResponse>('POST', '/api/runners/pairing-tokens/redeem', null, body, { authorization: `Bearer ${token}` }, `10.0.0.${++machine}`);

async function auditRows(action: string): Promise<{ actorId: string; target: string; data: Record<string, unknown> }[]> {
  return t.db<{ actorId: string; target: string; data: Record<string, unknown> }[]>`SELECT actor_id, target, data FROM audit_log WHERE action = ${action} ORDER BY created_at`;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  admin = await t.login('ola@example.com', 'Ola'); // first user: org owner
  member = await t.login('piotr@example.com', 'Piotr'); // member of the same org
});

afterAll(async () => {
  await t?.close();
});

describe('runner pairing tokens', () => {
  it('only admins mint, list and revoke tokens', async () => {
    expect((await mint({}, member)).status).toBe(403);
    expect((await api('GET', '/api/runners/pairing-tokens', member.token)).status).toBe(403);
    expect((await api('POST', '/api/runners/pairing-tokens', null, {})).status).toBe(401);
    expect((await mint({ ttlMinutes: 61 })).status).toBe(400);
    expect((await mint({ ttlMinutes: 0 })).status).toBe(400);
  });

  it('mints a short-lived token, stores only its hash and audits it', async () => {
    const before = Date.now();
    const res = await mint({ name: 'Build VPS' });
    expect(res.status).toBe(201);
    const created = res.body;
    expect(created).toMatchObject({ scope: 'runner', name: 'Build VPS', status: 'active', useAsMyDevice: false, createdBy: admin.user.id, usedAt: null });
    expect(created.token).toMatch(/^hive_rpt_[A-Za-z0-9_-]{20,}$/);
    const ttl = new Date(created.expiresAt).getTime() - before;
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000 + 5_000);

    const [row] = await t.db<{ tokenHash: string; orgId: string }[]>`SELECT token_hash, org_id FROM runner_pairing_tokens WHERE id = ${created.id}`;
    expect(row!.tokenHash).not.toContain(created.token);
    expect(row!.tokenHash).not.toContain(created.token.slice(9));
    const all = JSON.stringify(await t.db`SELECT * FROM runner_pairing_tokens`);
    expect(all).not.toContain(created.token.slice(9));

    const listed = (await api<RunnerPairingTokensResponse>('GET', '/api/runners/pairing-tokens', admin.token)).body.tokens;
    const mine = listed.find((x) => x.id === created.id);
    expect(mine).toMatchObject({ status: 'active', name: 'Build VPS' });
    expect(JSON.stringify(listed)).not.toContain(created.token);

    const audits = await auditRows('runner.pairing_token.created');
    const audit = audits.find((a) => a.target === created.id);
    expect(audit).toMatchObject({ actorId: admin.user.id, data: { name: 'Build VPS', ttlMinutes: 15, myDevice: false } });
    expect(JSON.stringify(audits)).not.toContain(created.token);
  });

  it('pairs a device once, owned by the admin, and the device token opens /ws/runner', async () => {
    const created = (await mint({ name: 'Build VPS' })).body;
    // the token goes only in the Authorization header; a missing / wrong one is 401
    expect((await api('POST', '/api/runners/pairing-tokens/redeem', null, { name: 'x', os: 'Linux' }, {}, '10.0.1.1')).status).toBe(401);
    expect((await redeem('hive_rpt_' + 'x'.repeat(43))).status).toBe(401);
    expect((await redeem(admin.token)).status).toBe(401);

    const first = await redeem(created.token);
    expect(first.status).toBe(201);
    // the admin's name for the device wins over the host name; not a `my-device` target by default
    expect(first.body.device).toMatchObject({ name: 'Build VPS', os: 'Linux', ownerId: admin.user.id, runnerVersion: '0.2.0', myDevice: false });
    expect(first.body.token).toMatch(/^hive_dev_/);

    // single use: a second redeem (a replay, or a parallel one) fails the same way
    const again = await redeem(created.token);
    expect(again.status).toBe(401);
    // the same answer as for a token that never existed (no oracle for which tokens were real)
    expect(again.body).toEqual((await redeem('hive_rpt_' + 'y'.repeat(43))).body);

    const listed = (await api<RunnerPairingTokensResponse>('GET', '/api/runners/pairing-tokens', admin.token)).body.tokens.find((x) => x.id === created.id);
    expect(listed).toMatchObject({ status: 'used', deviceId: first.body.device.id });

    const paired = (await auditRows('runner.device.paired')).find((a) => a.target === first.body.device.id);
    expect(paired).toMatchObject({ actorId: admin.user.id, data: { via: 'pairing_token', pairingTokenId: created.id } });

    const devices = (await api<{ devices: Device[] }>('GET', '/api/runners/devices', admin.token)).body.devices;
    expect(devices.map((d) => d.id)).toContain(first.body.device.id);

    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${first.body.token}` } });
    const hello = await new Promise<RunnerServerMessage>((resolve, reject) => {
      ws.on('message', (raw) => resolve(JSON.parse(raw.toString()) as RunnerServerMessage));
      ws.once('error', reject);
      ws.once('open', () => ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features: ['seq'], activeRuns: [] })));
    });
    expect(hello).toMatchObject({ t: 'hello', deviceId: first.body.device.id });
    ws.close();
  });

  it('parallel redeems: exactly one wins', async () => {
    const created = (await mint()).body;
    const results = await Promise.all(Array.from({ length: 5 }, () => redeem(created.token, { name: 'race', os: 'Linux' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(4);
  });

  it('honours useAsMyDevice and the host name when no name was given', async () => {
    const created = (await mint({ useAsMyDevice: true, ttlMinutes: 5 })).body;
    const res = await redeem(created.token, { name: 'vps-host', os: 'Linux' });
    expect(res.body.device).toMatchObject({ name: 'vps-host', myDevice: true });
  });

  it('is rate limited per address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await api('POST', '/api/runners/pairing-tokens/redeem', null, { name: 'x', os: 'Linux' }, { authorization: 'Bearer hive_rpt_nope' }, '10.0.2.1')).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('refuses expired and revoked tokens', async () => {
    const expired = (await mint()).body;
    await t.db`UPDATE runner_pairing_tokens SET expires_at = now() - interval '1 second' WHERE id = ${expired.id}`;
    expect((await redeem(expired.token)).status).toBe(401);
    const listed = (await api<RunnerPairingTokensResponse>('GET', '/api/runners/pairing-tokens', admin.token)).body.tokens.find((x) => x.id === expired.id);
    expect(listed?.status).toBe('expired');

    const revoked = (await mint()).body;
    expect((await api('DELETE', `/api/runners/pairing-tokens/${revoked.id}`, member.token)).status).toBe(403);
    expect((await api('DELETE', `/api/runners/pairing-tokens/${revoked.id}`, admin.token)).status).toBe(204);
    expect((await api('DELETE', `/api/runners/pairing-tokens/${revoked.id}`, admin.token)).status).toBe(404);
    expect((await redeem(revoked.token)).status).toBe(401);
    expect((await auditRows('runner.pairing_token.revoked')).some((a) => a.target === revoked.id)).toBe(true);
  });

  it('a token minted by someone who is no longer an admin pairs nothing', async () => {
    const orgId = (await t.db<{ orgId: string }[]>`SELECT org_id FROM org_members WHERE user_id = ${admin.user.id}`)[0]!.orgId;
    await t.db`UPDATE org_members SET role = 'admin' WHERE user_id = ${member.user.id} AND org_id = ${orgId}`;
    const created = (await mint({}, member)).body;
    expect(created.token).toBeTruthy();
    await t.db`UPDATE org_members SET role = 'member' WHERE user_id = ${member.user.id} AND org_id = ${orgId}`;
    expect((await redeem(created.token)).status).toBe(401);
    const owned = await t.db`SELECT id FROM runner_devices WHERE owner_id = ${member.user.id}`;
    expect(owned).toHaveLength(0);
  });
});
