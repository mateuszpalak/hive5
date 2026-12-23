import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { passwordChangedSchema, passwordStatusSchema, type AuthTokenResponse, type Me } from '@hive/contracts';
import { FREE_FAILURES } from '../src/core/auth/login-delay.ts';
import { createTestApp, type TestApp } from './helpers.ts';

const OLD = 'correct horse battery';
const NEW = 'another long password';

let t: TestApp;
let owner: { token: string };
let orgId: string;
let seq = 0;
const nextIp = () => `10.89.0.${++seq}`;

beforeAll(async () => {
  t = await createTestApp({ env: { HIVE_ALLOWED_DOMAINS: 'firma.example' } });
  owner = await t.login('owner@firma.example', 'Olga Owner');
  orgId = ((await t.app.inject({ url: '/api/me', headers: t.bearer(owner.token) })).json() as Me).orgs[0]!.id;
});
afterAll(() => t.close());

const post = (url: string, payload: object, token?: string) => t.app.inject({ method: 'POST', url, payload, remoteAddress: nextIp(), ...(token ? { headers: t.bearer(token) } : {}) });
const signIn = (email: string, password: string) => post('/api/auth/password', { email, password, client: 'desktop' });
const statusOf = async (token: string) => (await t.app.inject({ url: '/api/me', headers: t.bearer(token) })).statusCode;

async function account(email: string): Promise<string> {
  const { inviteToken } = (await post(`/api/orgs/${orgId}/invites`, { email, role: 'member' }, owner.token)).json() as { inviteToken: string };
  const res = await post('/api/auth/signup', { email, name: 'Ala', password: OLD, inviteToken, client: 'desktop' });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as AuthTokenResponse).token;
}

describe('changing the password (PLQ-890, D161)', () => {
  it('ends every other session and API token of the account and keeps this one', async () => {
    const mine = await account('ala@firma.example');
    const bystander = await account('jan@firma.example');
    const stolen = ((await signIn('ala@firma.example', OLD)).json() as AuthTokenResponse).token;
    const apiToken = ((await post('/api/me/tokens', { name: 'script' }, stolen)).json() as { token: string }).token;
    expect(await statusOf(apiToken)).toBe(200);
    const res = await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, mine);
    expect(res.statusCode, res.body).toBe(200);
    expect(passwordChangedSchema.parse(res.json()).revokedSessions).toBe(2);
    expect([await statusOf(mine), await statusOf(stolen), await statusOf(apiToken), await statusOf(bystander)]).toEqual([200, 401, 401, 200]);
    expect((await signIn('ala@firma.example', OLD)).statusCode).toBe(401);
    expect((await signIn('ala@firma.example', NEW)).statusCode).toBe(200);
    const audit = await t.db<{ data: unknown }[]>`SELECT data FROM audit_log WHERE action = 'auth.password.changed'`;
    expect(audit).toEqual([{ data: { revokedSessions: 2 } }]);
  });

  it('needs the current password, a long new one and an app session, and changes nothing otherwise', async () => {
    const mine = await account('ola@firma.example');
    const other = ((await signIn('ola@firma.example', OLD)).json() as AuthTokenResponse).token;
    const apiToken = ((await post('/api/me/tokens', { name: 'script' }, mine)).json() as { token: string }).token;
    expect((await post('/api/me/password', { currentPassword: 'wrong password', newPassword: NEW }, mine)).statusCode).toBe(403);
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: 'short' }, mine)).json()).toMatchObject({ error: { code: 'weak_password' } });
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, apiToken)).statusCode).toBe(403);
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW })).statusCode).toBe(401);
    expect([await statusOf(other), await statusOf(apiToken)]).toEqual([200, 200]);
    expect((await signIn('ola@firma.example', OLD)).statusCode).toBe(200);
  });

  it('guessing the current password from a taken-over session runs into the sign-in delay, from any address, and holds back only that session', async () => {
    const mine = await account('ewa@firma.example');
    const other = ((await signIn('ewa@firma.example', OLD)).json() as AuthTokenResponse).token;
    for (let i = 0; i <= FREE_FAILURES; i++) expect((await post('/api/me/password', { currentPassword: `guess ${i}`, newPassword: NEW }, mine)).statusCode).toBe(403);
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, mine)).statusCode).toBe(429);
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, other)).statusCode).toBe(200);
  });

  it('is offered only to an account with a password', async () => {
    const google = (await t.login('google@firma.example')).token;
    const status = async (token: string) => passwordStatusSchema.parse((await t.app.inject({ url: '/api/me/password', headers: t.bearer(token) })).json()).changeable;
    expect(await status(google)).toBe(false);
    expect(await status(await account('iza@firma.example'))).toBe(true);
    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, google)).statusCode).toBe(409);
    expect((await t.app.inject({ url: '/api/me/password' })).statusCode).toBe(401);
  });
});
