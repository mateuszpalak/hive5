import { Writable } from 'node:stream';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiErrorBodyStrictSchema, authConfigResponseSchema, setupStatusResponseSchema, type ApiErrorCode, type AuthTokenResponse, type Me } from '@hive/contracts';
import { CREDENTIAL_RATE_LIMIT } from '../src/core/auth/routes.ts';
import { hashPassword, isPasswordLongEnough, verifyPassword } from '../src/core/auth/passwords.ts';
import { loadConfig } from '../src/core/config.ts';
import { createTestApp, type TestApp } from './helpers.ts';

/** PLQ-523 (D50): one-time setup token, first admin with a password, password login. */

const SETUP_TOKEN = 'hive_setup_test-token-0123456789abcdefghij';
const PASSWORD = 'correct horse battery';
const admin = { email: 'Admin@Example.com', name: 'Ada Admin', password: PASSWORD };

const expectError = (res: { statusCode: number; json: () => unknown; body: string }, status: number, code: ApiErrorCode) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(apiErrorBodyStrictSchema.parse(res.json()).error.code).toBe(code);
};

/** each test gets its own client address, so the per-IP rate limit of one test does not leak into another */
let ipSeq = 1;
const nextIp = () => `10.0.0.${ipSeq++}`;

const needsSetup = async (t: TestApp) => setupStatusResponseSchema.parse((await t.app.inject({ url: '/api/setup' })).json()).needsSetup;
const authConfig = async (t: TestApp) => authConfigResponseSchema.parse((await t.app.inject({ url: '/auth/config' })).json());

describe('first-admin setup with HIVE_SETUP_TOKEN', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ env: { HIVE_SETUP_TOKEN: SETUP_TOKEN } });
  });
  afterAll(() => t.close());

  const setup = (payload: Record<string, unknown>) => t.app.inject({ method: 'POST', url: '/api/setup/admin', payload, remoteAddress: nextIp() });

  it('a server without users needs setup and offers no password login yet', async () => {
    expect(await needsSetup(t)).toBe(true);
    expect((await authConfig(t)).password).toBe(false);
  });

  it('rejects a wrong token without echoing it and stays open', async () => {
    const res = await setup({ ...admin, token: 'hive_setup_wrong-token-0123456789abcdef' });
    expectError(res, 403, 'invalid_setup_token');
    expect(res.body).not.toContain('wrong-token');
    expect(res.body).not.toContain(SETUP_TOKEN);
    expect(await needsSetup(t)).toBe(true);
  });

  it('rejects a password shorter than 12 characters', async () => {
    expectError(await setup({ ...admin, token: SETUP_TOKEN, password: 'short-pass1' }), 400, 'weak_password');
    // 11 emoji are 22 UTF-16 units but 11 characters: still too short
    expectError(await setup({ ...admin, token: SETUP_TOKEN, password: '🐝'.repeat(11) }), 400, 'weak_password');
    expectError(await setup({ token: SETUP_TOKEN, email: 'not-an-email', name: 'X', password: PASSWORD }), 400, 'validation_failed');
    expect(await needsSetup(t)).toBe(true);
  });

  it('creates the org and its owner and signs them in like a login', async () => {
    const res = await setup({ ...admin, token: SETUP_TOKEN });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as AuthTokenResponse;
    expect(body.token).toMatch(/^hive_/);
    expect(body.user.email).toBe('admin@example.com');
    expect(body.user.name).toBe('Ada Admin');
    expect(String(res.headers['set-cookie'])).toMatch(/hive_session=hive_.*HttpOnly/i);
    const me = (await t.app.inject({ url: '/api/me', headers: t.bearer(body.token) })).json() as Me;
    expect(me.orgs).toHaveLength(1);
    expect(me.orgs[0]!.role).toBe('owner');

    expect(await needsSetup(t)).toBe(false);
    expect((await authConfig(t)).password).toBe(true);

    // only a scrypt hash is stored; the setup token is written nowhere
    const [row] = await t.db<{ passwordHash: string }[]>`SELECT password_hash FROM users WHERE id = ${body.user.id}`;
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain(PASSWORD);
    const audit = await t.db<{ action: string; data: unknown }[]>`SELECT action, data FROM audit_log ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['auth.setup', 'auth.login']));
    expect(JSON.stringify(audit)).not.toContain(SETUP_TOKEN);
    expect(JSON.stringify(audit)).not.toContain(PASSWORD);
  });

  it('a second setup attempt is rejected, even with the right token', async () => {
    expectError(await setup({ email: 'second@example.com', name: 'Second', password: PASSWORD, token: SETUP_TOKEN }), 409, 'already_set_up');
    const [row] = await t.db<{ count: number }[]>`SELECT count(*)::int AS count FROM users`;
    expect(row?.count).toBe(1);
  });

  describe('password login', () => {
    const login = (payload: Record<string, unknown>, remoteAddress = nextIp()) => t.app.inject({ method: 'POST', url: '/api/auth/password', payload, remoteAddress });

    it('signs in with the right password (e-mail case-insensitive), a token for native clients', async () => {
      const res = await login({ email: 'ADMIN@example.com', password: PASSWORD, client: 'desktop' });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as AuthTokenResponse;
      expect(res.headers['set-cookie']).toBeUndefined();
      const me = await t.app.inject({ url: '/api/me', headers: t.bearer(body.token) });
      expect((me.json() as Me).user.email).toBe('admin@example.com');
    });

    it('a web login gets the session cookie', async () => {
      const res = await login({ email: admin.email, password: PASSWORD });
      expect(res.statusCode, res.body).toBe(200);
      const cookie = String(res.headers['set-cookie']).split(';')[0]!;
      expect((await t.app.inject({ url: '/api/me', headers: { cookie } })).statusCode).toBe(200);
    });

    it('answers the same for a wrong password, an unknown e-mail and an account without a password', async () => {
      expectError(await login({ email: admin.email, password: 'wrong password!!' }), 401, 'invalid_credentials');
      expectError(await login({ email: 'nobody@example.com', password: PASSWORD }), 401, 'invalid_credentials');
      // a Google / dev-login account has no password: password login never works for it
      await t.login('google-user@example.com');
      expectError(await login({ email: 'google-user@example.com', password: PASSWORD }), 401, 'invalid_credentials');
    });

    it('is not a sign-up: an unknown e-mail never gets an account', async () => {
      await login({ email: 'stranger@example.com', password: PASSWORD });
      const rows = await t.db`SELECT 1 FROM users WHERE email = 'stranger@example.com'`;
      expect(rows).toHaveLength(0);
    });

    it(`limits attempts to ${CREDENTIAL_RATE_LIMIT} a minute per client`, async () => {
      const ip = nextIp();
      for (let i = 0; i < CREDENTIAL_RATE_LIMIT; i++) {
        expectError(await login({ email: admin.email, password: `wrong password ${i}` }, ip), 401, 'invalid_credentials');
      }
      expectError(await login({ email: admin.email, password: PASSWORD }, ip), 429, 'rate_limited');
      // another client is not affected
      expect((await login({ email: admin.email, password: PASSWORD })).statusCode).toBe(200);
    });
  });
});

describe('first-admin setup with a generated token', () => {
  let t: TestApp;
  const lines: string[] = [];
  beforeAll(async () => {
    const sink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    t = await createTestApp({ log: pino({ level: 'warn' }, sink) });
  });
  afterAll(() => t.close());

  it('logs a generated hive_setup_ token once and accepts it', async () => {
    const found = lines.join('').match(/hive_setup_[A-Za-z0-9_-]+/g) ?? [];
    expect(found).toHaveLength(1);
    const token = found[0]!;
    expect(token).toHaveLength('hive_setup_'.length + 43); // 32 random bytes, base64url
    expect(await needsSetup(t)).toBe(true);
    const res = await t.app.inject({ method: 'POST', url: '/api/setup/admin', payload: { ...admin, token, client: 'desktop' }, remoteAddress: nextIp() });
    expect(res.statusCode, res.body).toBe(200);
    expect(await needsSetup(t)).toBe(false);
  });

  it('limits setup attempts per client', async () => {
    const ip = nextIp();
    for (let i = 0; i < CREDENTIAL_RATE_LIMIT; i++) {
      expect((await t.app.inject({ method: 'POST', url: '/api/setup/admin', payload: { ...admin, token: 'hive_setup_x' }, remoteAddress: ip })).statusCode).not.toBe(429);
    }
    expectError(await t.app.inject({ method: 'POST', url: '/api/setup/admin', payload: { ...admin, token: 'hive_setup_x' }, remoteAddress: ip }), 429, 'rate_limited');
  });
});

describe('setup closes when the first account comes another way', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ env: { HIVE_SETUP_TOKEN: SETUP_TOKEN } });
  });
  afterAll(() => t.close());

  it('a first dev (or Google) login ends setup and the token', async () => {
    expect(await needsSetup(t)).toBe(true);
    await t.login('first@example.com');
    expect(await needsSetup(t)).toBe(false);
    expectError(await t.app.inject({ method: 'POST', url: '/api/setup/admin', payload: { ...admin, token: SETUP_TOKEN }, remoteAddress: nextIp() }), 409, 'already_set_up');
    expect((await authConfig(t)).password).toBe(false);
  });
});

describe('HIVE_SETUP_TOKEN config', () => {
  const env = { NODE_ENV: 'development', DATABASE_URL: 'postgres://hive:hive@127.0.0.1:5442/hive' };

  it('is optional and must carry the hive_setup_ prefix with enough entropy', () => {
    expect(loadConfig(env).setupToken).toBe('');
    expect(loadConfig({ ...env, HIVE_SETUP_TOKEN: SETUP_TOKEN }).setupToken).toBe(SETUP_TOKEN);
    expect(() => loadConfig({ ...env, HIVE_SETUP_TOKEN: 'secret-0123456789abcdefghijklmnop' })).toThrow(/HIVE_SETUP_TOKEN/);
    expect(() => loadConfig({ ...env, HIVE_SETUP_TOKEN: 'hive_setup_short' })).toThrow(/HIVE_SETUP_TOKEN/);
  });
});

describe('password hashing', () => {
  it('round-trips with scrypt and a random salt', async () => {
    const a = await hashPassword(PASSWORD);
    const b = await hashPassword(PASSWORD);
    expect(a).not.toBe(b);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword(`${PASSWORD} `, a)).toBe(false);
  });

  it('rejects malformed or out-of-bounds stored hashes', async () => {
    expect(await verifyPassword(PASSWORD, 'plain')).toBe(false);
    expect(await verifyPassword(PASSWORD, 'scrypt$4194304$8$1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5a2V5')).toBe(false);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(isPasswordLongEnough('a'.repeat(11))).toBe(false);
    expect(isPasswordLongEnough('a'.repeat(12))).toBe(true);
    expect(isPasswordLongEnough('🐝'.repeat(11))).toBe(false);
    expect(isPasswordLongEnough('🐝'.repeat(12))).toBe(true);
  });
});
