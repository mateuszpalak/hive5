import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiErrorBodyStrictSchema, authConfigResponseSchema, type ApiErrorCode, type AuthTokenResponse, type Me, type OrgInviteResponse } from '@hive/contracts';
import { FIRST_DELAY_MS, FORGET_AFTER_MS, FREE_FAILURES, LoginDelay, MAX_DELAY_MS, clientNetwork, delayAfter } from '../src/core/auth/login-delay.ts';
import { hashPassword, verifyPassword } from '../src/core/auth/passwords.ts';
import { Identity } from '../src/core/identity.ts';
import { createTestApp, type TestApp } from './helpers.ts';

const PASSWORD = 'a long enough password';

const expectError = (res: { statusCode: number; json: () => unknown; body: string }, status: number, code: ApiErrorCode) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(apiErrorBodyStrictSchema.parse(res.json()).error.code).toBe(code);
};

let ipSeq = 1;
const nextIp = () => `10.1.0.${ipSeq++}`;

describe('password sign-up', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestApp({ env: { HIVE_ALLOWED_DOMAINS: 'firma.example' } });
  });
  afterAll(() => t.close());

  const signup = (payload: Record<string, unknown>) => t.app.inject({ method: 'POST', url: '/api/auth/signup', payload, remoteAddress: nextIp() });
  const login = (payload: Record<string, unknown>) => t.app.inject({ method: 'POST', url: '/api/auth/password', payload, remoteAddress: nextIp() });
  const me = async (token: string) => (await t.app.inject({ url: '/api/me', headers: t.bearer(token) })).json() as Me;

  const invite = async (email: string, role: 'member' | 'admin' = 'member', by = owner.token, org = orgId) => {
    const res = await t.app.inject({ method: 'POST', url: `/api/orgs/${org}/invites`, headers: t.bearer(by), payload: { email, role } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as OrgInviteResponse & { inviteToken: string };
  };
  const refusalOf = (res: { statusCode: number; json: () => unknown; body: string }) => {
    expectError(res, 403, 'forbidden');
    return res.body;
  };

  it('is refused while the server has no users, also for an allowlisted address: the setup token makes the first account (D50, D150)', async () => {
    refusalOf(await signup({ email: 'owner@firma.example', name: 'Olga', password: PASSWORD }));
    refusalOf(await signup({ email: 'owner@firma.example', name: 'Olga', password: PASSWORD, inviteToken: `hive_invite_${'a'.repeat(43)}` }));
    expect(await t.db`SELECT 1 FROM users`).toHaveLength(0);
    expect(await t.db`SELECT 1 FROM orgs`).toHaveLength(0);
    expect(authConfigResponseSchema.parse((await t.app.inject({ url: '/auth/config' })).json())).toMatchObject({ password: false, signup: false });
    owner = await t.login('owner@firma.example', 'Olga Owner');
    orgId = (await me(owner.token)).orgs[0]!.id;
  });

  it('reports password sign-in and sign-up in /auth/config', async () => {
    const config = authConfigResponseSchema.parse((await t.app.inject({ url: '/auth/config' })).json());
    expect(config.password).toBe(true);
    expect(config.signup).toBe(true);
  });

  it('refuses the right password from the address that kept failing and accepts it from another one', async () => {
    const email = 'delayed@mail.example';
    const { inviteToken } = await invite(email);
    expect((await signup({ email, name: 'Dee', password: PASSWORD, inviteToken })).statusCode).toBe(200);
    const from = (remoteAddress: string, password: string) => t.app.inject({ method: 'POST', url: '/api/auth/password', payload: { email, password, client: 'desktop' }, remoteAddress });
    for (let i = 0; i <= FREE_FAILURES; i++) expect((await from('10.77.0.1', `wrong password ${i}`)).statusCode).toBe(401);
    const held = await from('10.77.0.1', PASSWORD);
    expect(held.statusCode).toBe(429);
    expect(held.json()).toMatchObject({ error: { code: 'rate_limited', key: 'tooManyLoginAttemptsSeconds' } });
    expect((await from('10.77.0.2', PASSWORD)).statusCode).toBe(200);
  });

  it('the allowlist does not admit a password sign-up', async () => {
    refusalOf(await signup({ email: 'member@firma.example', name: 'Mia', password: PASSWORD }));
    expect(await t.db`SELECT 1 FROM users WHERE email = 'member@firma.example'`).toHaveLength(0);
  });

  it('an invited address signs up with the token of its invite and joins with the invited role', async () => {
    const { inviteToken } = await invite('guest@mail.example', 'admin');
    const res = await signup({ email: 'Guest@mail.example', name: 'Gus', password: PASSWORD, inviteToken });
    expect(res.statusCode, res.body).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/hive_session=hive_/);
    const guest = res.json() as AuthTokenResponse;
    expect((await me(guest.token)).orgs.map((o) => [o.id, o.role])).toEqual([[orgId, 'admin']]);
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE actor_id = ${guest.user.id}`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['auth.signup', 'auth.login']));
    const again = await signup({ email: 'guest@mail.example', name: 'Gus', password: 'another long password', inviteToken });
    refusalOf(again);
  });

  it('knowing the invited address is not enough, and every refusal reads the same', async () => {
    const { invite: pending, inviteToken } = await invite('boss@mail.example', 'admin');
    const other = await invite('other@mail.example');
    const bodies = [
      await signup({ email: 'boss@mail.example', name: 'X', password: PASSWORD }),
      await signup({ email: 'boss@mail.example', name: 'X', password: PASSWORD, inviteToken: '' }),
      await signup({ email: 'boss@mail.example', name: 'X', password: PASSWORD, inviteToken: `hive_invite_${'b'.repeat(43)}` }),
      await signup({ email: 'boss@mail.example', name: 'X', password: PASSWORD, inviteToken: other.inviteToken }),
      await signup({ email: 'stranger@mail.example', name: 'X', password: PASSWORD, inviteToken }),
      await signup({ email: 'stranger@mail.example', name: 'X', password: PASSWORD }),
      await signup({ email: 'owner@firma.example', name: 'X', password: PASSWORD }),
    ].map(refusalOf);
    expect(new Set(bodies).size).toBe(1);
    expect(await t.db`SELECT 1 FROM users WHERE email IN ('boss@mail.example', 'stranger@mail.example')`).toHaveLength(0);
    const [row] = await t.db<{ status: string; tokenHash: string }[]>`SELECT status, token_hash FROM org_invites WHERE id = ${pending.id}`;
    expect(row!.status).toBe('pending');
    expect(row!.tokenHash).not.toContain(inviteToken);
  });

  it('sending an invite again replaces its token; an expired, revoked or older invite has no working token', async () => {
    const first = await invite('resend@mail.example');
    const resend = async (id: string) => (await t.app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites/${id}/resend`, headers: t.bearer(owner.token) })).json() as { inviteToken: string };
    const second = await resend(first.invite.id);
    expect(second.inviteToken).not.toBe(first.inviteToken);
    refusalOf(await signup({ email: 'resend@mail.example', name: 'R', password: PASSWORD, inviteToken: first.inviteToken }));
    await t.db`UPDATE org_invites SET expires_at = now() - interval '1 minute' WHERE id = ${first.invite.id}`;
    refusalOf(await signup({ email: 'resend@mail.example', name: 'R', password: PASSWORD, inviteToken: second.inviteToken }));
    await t.db`UPDATE org_invites SET expires_at = now() + interval '1 day', token_hash = NULL WHERE id = ${first.invite.id}`;
    refusalOf(await signup({ email: 'resend@mail.example', name: 'R', password: PASSWORD }));
    const third = await resend(first.invite.id);
    expect((await signup({ email: 'resend@mail.example', name: 'R', password: PASSWORD, inviteToken: third.inviteToken })).statusCode).toBe(200);

    const revoked = await invite('revoked@mail.example');
    await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/invites/${revoked.invite.id}`, headers: t.bearer(owner.token) });
    refusalOf(await signup({ email: 'revoked@mail.example', name: 'R', password: PASSWORD, inviteToken: revoked.inviteToken }));
  });

  it('a password account joins only through an invite whose token it has, not by its unproven address', async () => {
    const [second] = await t.db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Second', 'second') RETURNING id`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${second!.id}, ${owner.user.id}, 'owner')`;
    const own = await invite('two@mail.example');
    const foreign = await invite('two@mail.example', 'admin', owner.token, second!.id);
    const created = (await signup({ email: 'two@mail.example', name: 'T', password: PASSWORD, inviteToken: own.inviteToken })).json() as AuthTokenResponse;
    expect((await me(created.token)).orgs.map((o) => o.id)).toEqual([orgId]);
    const withoutToken = (await login({ email: 'two@mail.example', password: PASSWORD })).json() as AuthTokenResponse;
    expect((await me(withoutToken.token)).orgs.map((o) => o.id)).toEqual([orgId]);
    const withToken = (await login({ email: 'two@mail.example', password: PASSWORD, inviteToken: foreign.inviteToken })).json() as AuthTokenResponse;
    expect((await me(withToken.token)).orgs.map((o) => o.id).sort()).toEqual([orgId, second!.id].sort());
  });

  it('refuses an address that is neither allowlisted nor invited, without creating it', async () => {
    const res = await signup({ email: 'stranger@mail.example', name: 'S', password: PASSWORD });
    expectError(res, 403, 'forbidden');
    expect(await t.db`SELECT 1 FROM users WHERE email = 'stranger@mail.example'`).toHaveLength(0);
  });

  it('gives an existing account (Google or password) the same refusal and never links a password to it', async () => {
    const refusal = apiErrorBodyStrictSchema.parse((await signup({ email: 'stranger@mail.example', name: 'S', password: PASSWORD })).json()).error.message;
    await t.login('googler@firma.example');
    const google = await signup({ email: 'GOOGLER@firma.example', name: 'G', password: PASSWORD, inviteToken: `hive_invite_${'c'.repeat(43)}` });
    expectError(google, 403, 'forbidden');
    expect(apiErrorBodyStrictSchema.parse(google.json()).error.message).toBe(refusal);
    const [row] = await t.db<{ passwordHash: string | null }[]>`SELECT password_hash FROM users WHERE email = 'googler@firma.example'`;
    expect(row!.passwordHash).toBeNull();
  });

  it('validates the input and the password length', async () => {
    expectError(await signup({ email: 'short@firma.example', name: 'S', password: 'short-pass1' }), 400, 'weak_password');
    expectError(await signup({ email: 'not-an-email', name: 'S', password: PASSWORD }), 400, 'validation_failed');
    expectError(await signup({ email: 'noname@firma.example', name: ' ', password: PASSWORD }), 400, 'validation_failed');
  });

  it('a password reset sets the new password and signs the account out everywhere', async () => {
    const { inviteToken } = await invite('member@firma.example');
    expect((await signup({ email: 'member@firma.example', name: 'Mia', password: PASSWORD, inviteToken })).statusCode).toBe(200);
    const before = (await login({ email: 'member@firma.example', password: PASSWORD, client: 'desktop' })).json() as AuthTokenResponse;
    const identity = new Identity(t.db, 'Hive5');
    const result = await identity.resetPassword('MEMBER@firma.example', await hashPassword('a brand new password'));
    expect(result?.revokedSessions).toBeGreaterThanOrEqual(1);
    expect((await t.app.inject({ url: '/api/me', headers: t.bearer(before.token) })).statusCode).toBe(401);
    expectError(await login({ email: 'member@firma.example', password: PASSWORD }), 401, 'invalid_credentials');
    expect((await login({ email: 'member@firma.example', password: 'a brand new password' })).statusCode).toBe(200);
    expect(await identity.resetPassword('nobody@firma.example', 'x')).toBeNull();
  });
});

describe('HIVE_PASSWORD_AUTH=0', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ env: { HIVE_ALLOWED_DOMAINS: 'firma.example', HIVE_PASSWORD_AUTH: '0' } });
  });
  afterAll(() => t.close());

  it('turns off password sign-in and sign-up', async () => {
    await t.login('first@firma.example');
    const config = authConfigResponseSchema.parse((await t.app.inject({ url: '/auth/config' })).json());
    expect(config.password).toBe(false);
    expect(config.signup).toBe(false);
    expectError(await t.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: 'x@firma.example', name: 'X', password: PASSWORD } }), 403, 'feature_disabled');
    expectError(await t.app.inject({ method: 'POST', url: '/api/auth/password', payload: { email: 'first@firma.example', password: PASSWORD } }), 403, 'feature_disabled');
  });
});

describe('login delay (D171)', () => {
  const waits = (delay: LoginDelay, email: string, source: string) => {
    try {
      delay.assertMayTry(email, source);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  };

  it('grows with each failure up to its maximum', () => {
    expect([1, FREE_FAILURES].map(delayAfter)).toEqual([0, 0]);
    expect([1, 2, 3].map((n) => delayAfter(FREE_FAILURES + n))).toEqual([FIRST_DELAY_MS, 2 * FIRST_DELAY_MS, 4 * FIRST_DELAY_MS]);
    expect(delayAfter(1_000)).toBe(MAX_DELAY_MS);
  });

  it('holds back only the account and network that failed, and only for the delay', () => {
    let now = 1_000;
    const delay = new LoginDelay(() => now);
    for (let i = 0; i <= FREE_FAILURES; i++) {
      expect(waits(delay, 'a@x.example', '10.0.0.1')).toBeNull();
      delay.recordFailure('a@x.example', '10.0.0.1');
    }
    expect(waits(delay, 'A@X.example', '10.0.0.1')).toMatch(/5 s/);
    expect(waits(delay, 'a@x.example', '10.0.0.2')).toBeNull();
    expect(waits(delay, 'b@x.example', '10.0.0.1')).toBeNull();
    now += FIRST_DELAY_MS;
    expect(waits(delay, 'a@x.example', '10.0.0.1')).toBeNull();
    delay.recordFailure('a@x.example', '10.0.0.1');
    expect(waits(delay, 'a@x.example', '10.0.0.1')).toMatch(/10 s/);
  });

  it('a success clears the failures and old failures expire', () => {
    let now = 0;
    const delay = new LoginDelay(() => now);
    const fail = (times: number) => {
      for (let i = 0; i < times; i++) delay.recordFailure('b@x.example', '10.0.0.1');
    };
    fail(FREE_FAILURES);
    delay.recordSuccess('b@x.example', '10.0.0.1');
    fail(FREE_FAILURES);
    expect(waits(delay, 'b@x.example', '10.0.0.1')).toBeNull();
    now += FORGET_AFTER_MS;
    fail(1);
    expect(waits(delay, 'b@x.example', '10.0.0.1')).toBeNull();
  });

  it('counts an IPv6 /64 as one client and an IPv4-mapped address as its IPv4 address', () => {
    expect(clientNetwork('2001:db8:1:2::1')).toBe(clientNetwork('2001:0db8:0001:0002:ffff:1:2:3'));
    expect(clientNetwork('2001:db8:1:2::1')).not.toBe(clientNetwork('2001:db8:1:3::1'));
    expect(clientNetwork('::ffff:10.1.2.3')).toBe('10.1.2.3');
    expect(clientNetwork('::1')).toBe('0:0:0:0::/64');
  });
});

describe('password hashing for sign-up', () => {
  it('stores no plain password', async () => {
    const hash = await hashPassword(PASSWORD);
    expect(hash).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
  });
});
