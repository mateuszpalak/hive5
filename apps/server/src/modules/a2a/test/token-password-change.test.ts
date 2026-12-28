import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent, AuthTokenResponse, Id } from '@hive/contracts';
import { hashPassword } from '../../../core/auth/passwords.ts';
import type { GoogleIdentity, GoogleOAuth } from '../../../core/auth/google.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { createFakeAgents } from './fakes.ts';

const OLD = 'correct horse battery';
const NEW = 'another long password';

const identityOf = (email: string): GoogleIdentity => ({ sub: `sub-${email}`, email, emailVerified: true, name: email.split('@')[0]!, picture: null, hd: null });
const google: GoogleOAuth = {
  authorizationUrl: ({ state }) => `https://accounts.google.test/auth?state=${state}`,
  exchangeCode: async ({ code }) => identityOf(code),
};

let t: TestApp;
let fakeAgents: Awaited<ReturnType<typeof createFakeAgents>>;
let owner: { token: string; a2a: string };
let orgId: Id;
let orgSlug: string;
let agent: Agent;
let seq = 0;

const post = (url: string, payload: object, token?: string) => t.app.inject({ method: 'POST', url, payload, remoteAddress: `10.90.0.${++seq}`, ...(token ? { headers: t.bearer(token) } : {}) });
const tokensUrl = () => `/api/a2a/exposures/${agent.id}/tokens`;

async function createA2AToken(session: string): Promise<string> {
  const res = await post(tokensUrl(), { name: 'partner' }, session);
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { token: string }).token;
}

const rpc = (token: string, method: string, params: object) => post(`/a2a/${orgSlug}/${agent.slug}`, { jsonrpc: '2.0', id: 1, method, params }, token);
const probe = async (token: string) => (await rpc(token, 'tasks/get', { id: 'none' })).statusCode;
const listed = async (session: string) => ((await t.app.inject({ url: tokensUrl(), headers: t.bearer(session) })).json() as { tokens: { userId: Id }[] }).tokens;

async function passwordAccount(email: string): Promise<{ token: string; id: Id; a2a: string }> {
  const { inviteToken } = (await post(`/api/orgs/${orgId}/invites`, { email, role: 'member' }, owner.token)).json() as { inviteToken: string };
  const res = await post('/api/auth/signup', { email, name: 'Ala', password: OLD, inviteToken, client: 'desktop' });
  expect(res.statusCode, res.body).toBe(200);
  const { token, user } = res.json() as AuthTokenResponse;
  return { token, id: user.id, a2a: await createA2AToken(token) };
}

async function googleLogin(email: string): Promise<number> {
  const start = await t.app.inject({ url: '/auth/google/start' });
  const state = new URL(start.headers.location as string).searchParams.get('state')!;
  const cookie = [start.headers['set-cookie']]
    .flat()
    .map((c) => String(c).split(';')[0])
    .join('; ');
  return (await t.app.inject({ url: `/auth/google/callback?code=${email}&state=${state}`, headers: { cookie } })).statusCode;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['a2a'], google, env: { HIVE_ALLOWED_DOMAINS: 'firma.example' } });
  fakeAgents = await createFakeAgents(t);
  const login = await t.login('owner@firma.example', 'Olga Owner');
  const [org] = await t.identity.listOrgs(login.user.id);
  orgId = org!.id;
  orgSlug = org!.slug;
  agent = await fakeAgents.addAgent(orgId, { slug: 'code-reviewer', name: 'Code Reviewer' });
  const published = await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${agent.id}`, headers: t.bearer(login.token), payload: { enabled: true } });
  expect(published.statusCode).toBe(200);
  owner = { token: login.token, a2a: await createA2AToken(login.token) };
});
afterAll(() => t.close());

describe('A2A tokens end with the password they were created under (PLQ-899, D150, D161)', () => {
  it('a password change ends the old tokens of that person only, and a new token works', async () => {
    const ala = await passwordAccount('ala@firma.example');
    expect([await probe(ala.a2a), await probe(owner.a2a)]).toEqual([200, 200]);

    expect((await post('/api/me/password', { currentPassword: 'wrong password', newPassword: NEW }, ala.token)).statusCode).toBe(403);
    expect(await probe(ala.a2a)).toBe(200);

    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, ala.token)).statusCode).toBe(200);
    expect([await probe(ala.a2a), await probe(owner.a2a)]).toEqual([401, 200]);
    expect(await listed(ala.token)).toEqual([]);
    expect((await listed(owner.token)).some((x) => x.userId === ala.id)).toBe(false);

    const fresh = await createA2AToken(ala.token);
    expect([await probe(fresh), await probe(ala.a2a)]).toEqual([200, 401]);
    expect(await listed(ala.token)).toHaveLength(1);
  });

  it('the first Google sign-in that clears a password ends them, a later one does not', async () => {
    const jan = await passwordAccount('jan@firma.example');
    expect(await googleLogin('jan@firma.example')).toBe(302);
    expect([await probe(jan.a2a), await probe(owner.a2a)]).toEqual([401, 200]);

    const session = await t.sessions.create(jan.id, { client: 'desktop' });
    const fresh = await createA2AToken(session.token);
    expect(await googleLogin('jan@firma.example')).toBe(302);
    expect(await probe(fresh)).toBe(200);
  });

  it("the operator's reset, which runs outside the server, ends them", async () => {
    const ola = await passwordAccount('ola@firma.example');
    expect(await t.identity.resetPassword('ola@firma.example', await hashPassword(NEW))).toMatchObject({ userId: ola.id });
    expect([await probe(ola.a2a), await probe(owner.a2a)]).toEqual([401, 200]);
  });

  it('a run already started goes on, out of reach of the old token', async () => {
    const ewa = await passwordAccount('ewa@firma.example');
    const message = { kind: 'message', messageId: crypto.randomUUID(), role: 'user', parts: [{ kind: 'text', text: 'work slowly' }] };
    const sent = await rpc(ewa.a2a, 'message/send', { message, configuration: { blocking: false } });
    const { id } = (sent.json() as { result: { id: string } }).result;
    await expect.poll(() => fakeAgents.runs.length).toBe(1);

    expect((await post('/api/me/password', { currentPassword: OLD, newPassword: NEW }, ewa.token)).statusCode).toBe(200);
    expect((await rpc(ewa.a2a, 'tasks/get', { id })).statusCode).toBe(401);
    expect((await rpc(ewa.a2a, 'tasks/cancel', { id })).statusCode).toBe(401);
    expect(fakeAgents.runs[0]!.cancelled).toBe(false);

    const fresh = await createA2AToken(ewa.token);
    expect((await rpc(fresh, 'tasks/get', { id })).json()).toMatchObject({ result: { id } });
    await rpc(fresh, 'tasks/cancel', { id });
    expect(fakeAgents.runs[0]!.cancelled).toBe(true);
  });
});
