import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, DevicesResponse, HostRunnerInfo, HostRunnerPollResponse, RegisterDeviceResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { hostSecretHash } from '../host-runner.ts';

/** PLQ-590 (D64 2b): the host runner server.sh sets up unpaired, claimed by the first admin. */

const SECRET = `hive_host_${'a1b2c3d4'.repeat(8)}`;
const OTHER_SECRET = `hive_host_${'f0e1d2c3'.repeat(8)}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let machine = 0;

function client(t: TestApp) {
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
  // the poll is rate limited per address: each call comes from its own one here
  const poll = (secret: string, body: object = { name: 'minipc', os: 'Linux', runnerVersion: '0.3.0' }) =>
    api<HostRunnerPollResponse>('POST', '/api/runners/host/poll', null, body, { authorization: `Bearer ${secret}` }, `10.9.0.${++machine % 250}`);
  const host = (who: AuthTokenResponse) => api<HostRunnerInfo>('GET', '/api/runners/host', who.token);
  const claim = (who: AuthTokenResponse) => api<HostRunnerInfo>('POST', '/api/runners/host/claim', who.token, {});
  const remove = (who: AuthTokenResponse) => api<HostRunnerInfo>('POST', '/api/runners/host/remove', who.token, {});
  const audits = (action: string) => t.db<{ actorId: string; data: Record<string, unknown> }[]>`SELECT actor_id, data FROM audit_log WHERE action = ${action} ORDER BY created_at`;
  return { api, poll, host, claim, remove, audits };
}

async function promote(t: TestApp, userId: string) {
  await t.db`UPDATE org_members SET role = 'admin' WHERE user_id = ${userId}`;
}

describe('hostSecretHash', () => {
  it('accepts only a SHA-256 in hex', () => {
    expect(hostSecretHash(sha(SECRET))).toBe(sha(SECRET));
    expect(hostSecretHash(` ${sha(SECRET).toUpperCase()} `)).toBe(sha(SECRET));
    for (const bad of [undefined, '', 'abc', SECRET, `${sha(SECRET)}0`]) expect(hostSecretHash(bad)).toBeNull();
  });
});

describe('host runner claimed by the first admin', () => {
  let t: TestApp;
  let c: ReturnType<typeof client>;
  let first: AuthTokenResponse;
  let second: AuthTokenResponse;
  let member: AuthTokenResponse;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['runners'], env: { HIVE_HOST_RUNNER_SECRET_HASH: sha(SECRET) } });
    c = client(t);
    first = await t.login('ola@example.com', 'Ola'); // first account: owner of the first org
    second = await t.login('adam@example.com', 'Adam');
    member = await t.login('piotr@example.com', 'Piotr');
    await promote(t, second.user.id);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('refuses an unknown secret and answers the right one with "unclaimed"', async () => {
    expect((await c.poll(OTHER_SECRET)).status).toBe(401);
    expect((await c.poll('hive_rpt_notahostsecretnotahostsecret')).status).toBe(401);
    expect((await c.api('POST', '/api/runners/host/poll', null, { name: 'x' })).status).toBe(401);
    const r = await c.poll(SECRET);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'unclaimed', intervalSeconds: 10 });
  });

  it('shows the unclaimed host to admins of the first org; only the first admin may claim', async () => {
    expect((await c.host(member)).status).toBe(403);
    const mine = await c.host(first);
    expect(mine.body).toMatchObject({ state: 'unclaimed', online: true, name: 'minipc', os: 'Linux', runnerVersion: '0.3.0', canClaim: true, deviceId: null });
    expect((await c.host(second)).body).toMatchObject({ state: 'unclaimed', canClaim: false });
    expect((await c.claim(second)).status).toBe(403);
    expect((await c.remove(second)).status).toBe(403);
    expect((await c.claim(member)).status).toBe(403);
    // an unclaimed host runner is no device: it gets no runs
    expect((await c.api<DevicesResponse>('GET', '/api/runners/devices', first.token)).body.devices).toHaveLength(0);
  });

  it('claims once: the runner gets a one-time pairing token and pairs as the admin’s own device', async () => {
    const claimed = await c.claim(first);
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ state: 'connecting', claimedBy: first.user.id });
    expect((await c.claim(first)).status).toBe(409);

    const [audit] = await c.audits('runner.host.claimed');
    expect(audit).toMatchObject({ actorId: first.user.id, data: { name: 'minipc', os: 'Linux' } });
    const [minted] = await c.audits('runner.pairing_token.created');
    expect(minted).toMatchObject({ actorId: first.user.id, data: { myDevice: true, via: 'host_claim', ttlMinutes: 15 } });

    const got = await c.poll(SECRET);
    expect(got.status).toBe(200);
    if (got.body.status !== 'claimed') throw new Error('expected the pairing token');
    expect(got.body.pairingToken).toMatch(/^hive_rpt_/);
    // once only: the sealed token is wiped, the next poll just waits
    expect((await c.poll(SECRET)).body).toEqual({ status: 'unclaimed', intervalSeconds: 10 });
    const rows = await t.db<{ tokenEnc: string | null; status: string }[]>`SELECT token_enc, status FROM runner_host_claims`;
    expect(rows).toEqual([{ tokenEnc: null, status: 'delivered' }]);
    // the host secret is nowhere in the database
    const dump = JSON.stringify(await t.db`SELECT * FROM runner_host_claims`) + JSON.stringify(await t.db`SELECT * FROM audit_log`);
    expect(dump).not.toContain(SECRET.slice(10));
    expect(dump).not.toContain(got.body.pairingToken.slice(9));

    const redeemed = await c.api<RegisterDeviceResponse>(
      'POST',
      '/api/runners/pairing-tokens/redeem',
      null,
      { name: 'minipc', os: 'Linux', runnerVersion: '0.3.0' },
      { authorization: `Bearer ${got.body.pairingToken}` },
      '10.9.1.1',
    );
    expect(redeemed.status).toBe(201);
    expect(redeemed.body.device).toMatchObject({ ownerId: first.user.id, name: 'minipc', myDevice: true });

    expect((await c.host(first)).body).toMatchObject({ state: 'claimed', deviceId: redeemed.body.device.id, claimedBy: first.user.id });
    // paired: the host secret is done
    expect((await c.poll(SECRET)).status).toBe(410);
    expect((await c.remove(first)).status).toBe(409);
  });
});

describe('host runner removed, and a claim that lapses', () => {
  let t: TestApp;
  let c: ReturnType<typeof client>;
  let first: AuthTokenResponse;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['runners'], env: { HIVE_HOST_RUNNER_SECRET_HASH: sha(OTHER_SECRET) } });
    c = client(t);
    first = await t.login('ola@example.com', 'Ola');
  });
  afterAll(async () => {
    await t?.close();
  });

  it('cannot be claimed while the runner is not connected', async () => {
    expect((await c.host(first)).body).toMatchObject({ state: 'unclaimed', online: false });
    expect((await c.claim(first)).status).toBe(409);
  });

  it('a claim whose token was never redeemed in time goes back to unclaimed', async () => {
    await c.poll(OTHER_SECRET);
    expect((await c.claim(first)).status).toBe(200);
    await t.db`UPDATE runner_pairing_tokens SET expires_at = now() - interval '1 minute'`;
    expect((await c.poll(OTHER_SECRET)).body).toEqual({ status: 'unclaimed', intervalSeconds: 10 });
    expect((await c.host(first)).body).toMatchObject({ state: 'unclaimed' });
  });

  it('remove: the runner gets 410 and stops; it cannot be claimed any more', async () => {
    await c.poll(OTHER_SECRET);
    expect((await c.claim(first)).status).toBe(200);
    // claimed, not paired yet: removing revokes the claim's token too
    const removed = await c.remove(first);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ state: 'removed' });
    const tokens = await t.db<{ revokedAt: string | null; usedAt: string | null }[]>`SELECT revoked_at, used_at FROM runner_pairing_tokens ORDER BY created_at DESC LIMIT 1`;
    expect(tokens[0]!.revokedAt).not.toBeNull();
    expect((await c.poll(OTHER_SECRET)).status).toBe(410);
    expect((await c.claim(first)).status).toBe(409);
    expect((await c.remove(first)).status).toBe(409);
    const [audit] = await c.audits('runner.host.removed');
    expect(audit).toMatchObject({ actorId: first.user.id });
  });
});

describe('server without a host runner', () => {
  let t: TestApp;
  let c: ReturnType<typeof client>;
  let first: AuthTokenResponse;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['runners'] });
    c = client(t);
    first = await t.login('ola@example.com', 'Ola');
  });
  afterAll(async () => {
    await t?.close();
  });

  it('reports none and refuses every secret', async () => {
    expect((await c.host(first)).body).toMatchObject({ state: 'none', canClaim: false });
    expect((await c.poll(SECRET)).status).toBe(401);
    expect((await c.claim(first)).status).toBe(404);
  });
});
