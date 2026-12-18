import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiErrorBodyStrictSchema, authConfigResponseSchema, type ApiErrorCode, type AuthTokenResponse, type Me } from '@hive/contracts';
import { LOCKOUT_FAILURES, LOCKOUT_WINDOW_MS, LoginLockout } from '../src/core/auth/lockout.ts';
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

  it('the first allowlisted sign-up on a fresh server becomes the org owner, like the first Google user', async () => {
    const res = await signup({ email: 'Owner@firma.example', name: 'Olga Owner', password: PASSWORD, client: 'desktop' });
    expect(res.statusCode, res.body).toBe(200);
    owner = res.json() as AuthTokenResponse;
    expect(owner.user.email).toBe('owner@firma.example');
    const profile = await me(owner.token);
    expect(profile.orgs).toHaveLength(1);
    expect(profile.orgs[0]!.role).toBe('owner');
    orgId = profile.orgs[0]!.id;
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE actor_id = ${owner.user.id}`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['auth.signup', 'auth.login']));
    expect((await login({ email: 'owner@firma.example', password: PASSWORD })).statusCode).toBe(200);
  });

  it('reports password sign-in and sign-up in /auth/config', async () => {
    const config = authConfigResponseSchema.parse((await t.app.inject({ url: '/auth/config' })).json());
    expect(config.password).toBe(true);
    expect(config.signup).toBe(true);
  });

  it('a later allowlisted sign-up joins as a member', async () => {
    const res = await signup({ email: 'member@firma.example', name: 'Mia', password: PASSWORD });
    expect(res.statusCode, res.body).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/hive_session=hive_/);
    expect((await me((res.json() as AuthTokenResponse).token)).orgs[0]!.role).toBe('member');
  });

  it('an invited address outside the allowlist signs up and joins with the invited role', async () => {
    const inv = await t.app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites`, headers: t.bearer(owner.token), payload: { email: 'guest@mail.example', role: 'admin' } });
    expect(inv.statusCode, inv.body).toBe(201);
    const res = await signup({ email: 'guest@mail.example', name: 'Gus', password: PASSWORD });
    expect(res.statusCode, res.body).toBe(200);
    const profile = await me((res.json() as AuthTokenResponse).token);
    expect(profile.orgs.map((o) => [o.id, o.role])).toEqual([[orgId, 'admin']]);
  });

  it('refuses an address that is neither allowlisted nor invited, without creating it', async () => {
    const res = await signup({ email: 'stranger@mail.example', name: 'S', password: PASSWORD });
    expectError(res, 403, 'forbidden');
    expect(await t.db`SELECT 1 FROM users WHERE email = 'stranger@mail.example'`).toHaveLength(0);
  });

  it('gives an existing account (Google or password) the same refusal and never links a password to it', async () => {
    const refusal = apiErrorBodyStrictSchema.parse((await signup({ email: 'stranger@mail.example', name: 'S', password: PASSWORD })).json()).error.message;
    await t.login('googler@firma.example');
    const google = await signup({ email: 'GOOGLER@firma.example', name: 'G', password: PASSWORD });
    expectError(google, 403, 'forbidden');
    expect(apiErrorBodyStrictSchema.parse(google.json()).error.message).toBe(refusal);
    const [row] = await t.db<{ passwordHash: string | null }[]>`SELECT password_hash FROM users WHERE email = 'googler@firma.example'`;
    expect(row!.passwordHash).toBeNull();
    const again = await signup({ email: 'owner@firma.example', name: 'X', password: 'another long password' });
    expect(apiErrorBodyStrictSchema.parse(again.json()).error.message).toBe(refusal);
    expect((await login({ email: 'owner@firma.example', password: PASSWORD })).statusCode).toBe(200);
  });

  it('validates the input and the password length', async () => {
    expectError(await signup({ email: 'short@firma.example', name: 'S', password: 'short-pass1' }), 400, 'weak_password');
    expectError(await signup({ email: 'not-an-email', name: 'S', password: PASSWORD }), 400, 'validation_failed');
    expectError(await signup({ email: 'noname@firma.example', name: ' ', password: PASSWORD }), 400, 'validation_failed');
  });

  it('a password reset sets the new password and signs the account out everywhere', async () => {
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

describe('login lockout', () => {
  it(`locks an e-mail after ${LOCKOUT_FAILURES} failures for the window, case-insensitive`, () => {
    let now = 1_000;
    const lockout = new LoginLockout(() => now);
    for (let i = 0; i < LOCKOUT_FAILURES - 1; i++) lockout.recordFailure('a@x.example');
    expect(lockout.lockedForMs('A@x.example')).toBe(0);
    lockout.recordFailure('A@X.example');
    expect(lockout.lockedForMs('a@x.example')).toBe(LOCKOUT_WINDOW_MS);
    now += LOCKOUT_WINDOW_MS;
    expect(lockout.lockedForMs('a@x.example')).toBe(0);
  });

  it('a success clears the failures and old failures expire', () => {
    let now = 0;
    const lockout = new LoginLockout(() => now);
    for (let i = 0; i < LOCKOUT_FAILURES - 1; i++) lockout.recordFailure('b@x.example');
    lockout.recordSuccess('b@x.example');
    lockout.recordFailure('b@x.example');
    expect(lockout.lockedForMs('b@x.example')).toBe(0);
    for (let i = 0; i < LOCKOUT_FAILURES - 2; i++) lockout.recordFailure('b@x.example');
    now += LOCKOUT_WINDOW_MS;
    lockout.recordFailure('b@x.example');
    expect(lockout.lockedForMs('b@x.example')).toBe(0);
  });
});

describe('password hashing for sign-up', () => {
  it('stores no plain password', async () => {
    const hash = await hashPassword(PASSWORD);
    expect(hash).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
  });
});
