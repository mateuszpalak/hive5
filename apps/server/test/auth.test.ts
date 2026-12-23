import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WS_CLOSE, type AuthTokenResponse, type Me, type OrgRole } from '@hive/contracts';
import type { GoogleIdentity, GoogleOAuth } from '../src/core/auth/google.ts';
import { isAllowedNativeRedirect, safeReturnTo } from '../src/core/auth/routes.ts';
import { isEmailAllowed } from '../src/core/config.ts';
import { createTestApp, type TestApp } from './helpers.ts';

function fakeGoogle(identities: Record<string, GoogleIdentity>) {
  const seen: { codeVerifier: string; nonce: string; redirectUri: string }[] = [];
  const client: GoogleOAuth = {
    authorizationUrl: ({ state, codeChallenge, nonce, redirectUri }) =>
      `https://accounts.google.test/auth?state=${state}&code_challenge=${codeChallenge}&nonce=${nonce}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    async exchangeCode({ code, codeVerifier, nonce, redirectUri }) {
      seen.push({ codeVerifier, nonce, redirectUri });
      const id = identities[code];
      if (!id) throw new Error('bad code');
      return id;
    },
  };
  return { client, seen };
}

const identity = (email: string, sub: string, verified = true): GoogleIdentity => ({
  sub,
  email,
  emailVerified: verified,
  name: email.split('@')[0]!,
  picture: null,
  hd: null,
});

const cookieFrom = (setCookie: string | string[] | undefined) => {
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return raw?.split(';')[0] ?? '';
};

describe('auth helpers', () => {
  it('validates native redirects', () => {
    expect(isAllowedNativeRedirect('hive5://auth')).toBe(true);
    expect(isAllowedNativeRedirect('http://127.0.0.1:53111/callback')).toBe(true);
    expect(isAllowedNativeRedirect('http://localhost:9000/')).toBe(true);
    expect(isAllowedNativeRedirect('http://127.0.0.1/')).toBe(false);
    expect(isAllowedNativeRedirect('https://evil.example/cb')).toBe(false);
    expect(isAllowedNativeRedirect('http://127.0.0.1.evil.example:80/')).toBe(false);
    expect(isAllowedNativeRedirect('javascript:alert(1)')).toBe(false);
  });

  it('sanitizes returnTo', () => {
    expect(safeReturnTo('/chat/1')).toBe('/chat/1');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil')).toBe('/');
    expect(safeReturnTo(undefined)).toBe('/');
    expect(safeReturnTo('/\t/evil.example')).toBe('/');
    expect(safeReturnTo('/\n/evil.example')).toBe('/');
    expect(safeReturnTo('/chat?x=1#m')).toBe('/chat?x=1#m');
  });

  it('checks the allowlist by e-mail and domain', () => {
    const cfg = { allowedEmails: ['ala@mail.example'], allowedDomains: ['firma.example'] };
    expect(isEmailAllowed(cfg, 'Ala@Mail.example')).toBe(true);
    expect(isEmailAllowed(cfg, 'jan@firma.example')).toBe(true);
    expect(isEmailAllowed(cfg, 'jan@sub.firma.example')).toBe(false);
    expect(isEmailAllowed(cfg, 'ola@mail.example')).toBe(false);
    expect(isEmailAllowed({ allowedEmails: [], allowedDomains: [] }, 'x@y.z')).toBe(false);
  });
});

describe('dev login, sessions and guards', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let member: AuthTokenResponse;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await t.login('owner@example.com', 'Olga Owner');
    member = await t.login('member@example.com', 'Marek Member');
  });
  afterAll(() => t.close());

  it('first user becomes org owner, next users join as members', async () => {
    const me1 = (await t.app.inject({ url: '/api/me', headers: t.bearer(owner.token) })).json() as Me;
    const me2 = (await t.app.inject({ url: '/api/me', headers: t.bearer(member.token) })).json() as Me;
    expect(me1.orgs).toHaveLength(1);
    expect(me1.orgs[0]!.role).toBe('owner');
    expect(me2.orgs[0]!.id).toBe(me1.orgs[0]!.id);
    expect(me2.orgs[0]!.role).toBe('member');
  });

  it('rejects unauthenticated and invalid tokens', async () => {
    expect((await t.app.inject({ url: '/api/me' })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/me', headers: t.bearer('hive_nope') })).statusCode).toBe(401);
    const body = (await t.app.inject({ url: '/api/me' })).json();
    expect(body.error.code).toBe('unauthorized');
  });

  it('web dev login sets an httpOnly cookie that authenticates', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'web@example.com' } });
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers['set-cookie'];
    expect(String(setCookie)).toMatch(/hive_session=hive_.*HttpOnly/i);
    const me = await t.app.inject({ url: '/api/me', headers: { cookie: cookieFrom(setCookie) } });
    expect(me.statusCode).toBe(200);
    expect((me.json() as Me).user.email).toBe('web@example.com');
  });

  it('a session cookie sent from a foreign origin does not authenticate a write or a socket', async () => {
    const cookie = cookieFrom((await t.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'web@example.com' } })).headers['set-cookie']);
    const write = async (headers: Record<string, string>) => (await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers, payload: { theme: 'dark' } })).statusCode;
    const own = { host: 'hive.lan:3000', origin: 'http://hive.lan:3000' };
    expect(await write({ cookie })).toBe(200);
    expect(await write({ cookie, ...own })).toBe(200);
    expect(await write({ cookie, origin: 'tauri://localhost' })).toBe(200);
    for (const origin of ['https://evil.example', 'http://hive.lan:4000', 'null']) expect(await write({ cookie, host: own.host, origin })).toBe(401);
    const { token } = await t.login('web@example.com');
    expect(await write({ ...t.bearer(token), origin: 'https://evil.example' })).toBe(200);

    await t.app.ready();
    const firstFrame = async (headers: Record<string, string>) => {
      const ws = await t.app.injectWS('/ws', { headers });
      const code = await Promise.race([new Promise<number>((resolve) => ws.once('close', resolve)), new Promise<string>((resolve) => ws.once('message', () => resolve('hello')))]);
      ws.terminate();
      return code;
    };
    expect(await firstFrame({ cookie, ...own })).toBe('hello');
    expect(await firstFrame({ cookie, host: own.host, origin: 'https://evil.example' })).toBe(WS_CLOSE.unauthorized);
  });

  it('logout revokes the session', async () => {
    const s = await t.login('temp@example.com');
    expect((await t.app.inject({ method: 'POST', url: '/auth/logout', headers: t.bearer(s.token) })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/me', headers: t.bearer(s.token) })).statusCode).toBe(401);
  });

  it('requireOrgRole: members create projects without a repository (D76), admins with one', async () => {
    const denied = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(member.token), payload: { name: 'Nope', settings: { githubRepo: 'acme/nope' } } });
    expect(denied.statusCode).toBe(403);
    const orgId = (await t.app.inject({ url: '/api/me', headers: t.bearer(member.token) })).json().orgs[0].id;
    expect((await t.app.inject({ url: `/api/orgs/${orgId}/invites`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    const created = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Sklep Internetowy' } });
    expect(created.statusCode).toBe(201);
    expect(created.json().project.slug).toBe('sklep-internetowy');
    const dup = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Sklep internetowy' } });
    expect(dup.statusCode).toBe(409);
    const mine = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(member.token), payload: { name: 'Member project' } });
    expect(mine.statusCode).toBe(201);
    const list = await t.app.inject({ url: '/api/projects', headers: t.bearer(member.token) });
    expect(list.json().projects).toHaveLength(2);
  });

  it('requireOrgRole rejects foreign org ids', async () => {
    const res = await t.app.inject({
      url: '/api/projects',
      headers: { ...t.bearer(owner.token), 'x-hive-org': '00000000-0000-0000-0000-000000000000' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('owner can promote a member; the last owner cannot be demoted', async () => {
    const me = (await t.app.inject({ url: '/api/me', headers: t.bearer(owner.token) })).json() as Me;
    const orgId = me.orgs[0]!.id;
    const promote = await t.app.inject({
      method: 'PATCH',
      url: `/api/orgs/${orgId}/members/${member.user.id}`,
      headers: t.bearer(owner.token),
      payload: { role: 'admin' },
    });
    expect(promote.statusCode).toBe(200);
    const demoteSelf = await t.app.inject({
      method: 'PATCH',
      url: `/api/orgs/${orgId}/members/${owner.user.id}`,
      headers: t.bearer(owner.token),
      payload: { role: 'member' },
    });
    expect(demoteSelf.statusCode).toBe(409);
    const members = await t.app.inject({ url: `/api/orgs/${orgId}/members`, headers: t.bearer(member.token) });
    expect(
      members
        .json()
        .members.map((m: { role: string }) => m.role)
        .sort(),
    ).toEqual(['admin', 'member', 'member', 'owner']);
  });

  it('two owners who demote or remove each other at the same time leave one owner', async () => {
    const orgId = ((await t.app.inject({ url: '/api/me', headers: t.bearer(owner.token) })).json() as Me).orgs[0]!.id;
    const setRole = (userId: string, role: OrgRole) => t.db`UPDATE org_members SET role = ${role} WHERE org_id = ${orgId} AND user_id = ${userId}`;
    const owners = async () => (await t.db`SELECT 1 FROM org_members WHERE org_id = ${orgId} AND role = 'owner'`).length;
    for (let round = 0; round < 5; round++) {
      await setRole(member.user.id, 'owner');
      const results = await Promise.allSettled([t.identity.setMemberRole(orgId, owner.user.id, 'admin'), t.identity.setMemberRole(orgId, member.user.id, 'admin')]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await owners()).toBe(1);
      await setRole(owner.user.id, 'owner');
    }
    await setRole(member.user.id, 'admin');
    await expect(t.identity.removeMember(orgId, owner.user.id, member.user.id)).rejects.toMatchObject({ status: 409 });
    expect(await owners()).toBe(1);
  });

  it('refuses settings over the size limit, also when they grow in small steps', async () => {
    const h = t.bearer(member.token);
    const patch = async (payload: Record<string, unknown>) => (await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload })).statusCode;
    const third = 'x'.repeat(100 * 1024);
    expect(await patch({ a: third.repeat(3) })).toBe(413);
    expect(await patch({ a: third })).toBe(200);
    expect(await patch({ b: third })).toBe(200);
    expect(await patch({ c: third })).toBe(413);
    expect(await patch({ a: null, b: null })).toBe(200);
    const project = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Big', settings: { a: third.repeat(3) } } });
    expect(project.statusCode).toBe(413);
  });

  it('merges user settings and removes nulls', async () => {
    const h = t.bearer(member.token);
    await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { theme: 'dark', locale: 'pl' } });
    const res = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { locale: null, currentOrgId: 'x' } });
    expect(res.json().settings).toEqual({ theme: 'dark', currentOrgId: 'x' });
  });

  it('stores the pinned agents of the chat sidebar per org and refuses a malformed value (D71)', async () => {
    const h = t.bearer(member.token);
    const org = '11111111-1111-4111-8111-111111111111';
    const agents = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    const ok = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { pinnedAgents: { [org]: agents } } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings.pinnedAgents).toEqual({ [org]: agents });
    for (const bad of [{ [org]: 'x' }, { 'not-an-org': agents }, { [org]: ['nope'] }, { [org]: Array.from({ length: 10 }, () => agents[0]) }, [agents]]) {
      const res = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { pinnedAgents: bad } });
      expect(res.statusCode).toBe(400);
    }
    const kept = await t.app.inject({ url: '/api/me', headers: h });
    expect(kept.json().settings.pinnedAgents).toEqual({ [org]: agents });
    const cleared = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { pinnedAgents: null } });
    expect(cleared.json().settings.pinnedAgents).toBeUndefined();
  });

  it('stores the last seen release as a semver that only moves forward (D77)', async () => {
    const h = t.bearer(member.token);
    const patch = (value: unknown) => t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { lastSeenRelease: value } });
    const first = await patch('0.2.0');
    expect(first.statusCode).toBe(200);
    expect(first.json().settings.lastSeenRelease).toBe('0.2.0');
    for (const bad of ['latest', 'v0.3.0', '0.3', 3, { v: '0.3.0' }]) expect((await patch(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await patch('0.1.9')).json().settings.lastSeenRelease).toBe('0.2.0');
    expect((await patch('0.2.0-preview.1')).json().settings.lastSeenRelease).toBe('0.2.0');
    expect((await patch(null)).json().settings.lastSeenRelease).toBe('0.2.0');
    expect((await patch('0.10.0')).json().settings.lastSeenRelease).toBe('0.10.0');
    const me = await t.app.inject({ url: '/api/me', headers: h });
    expect(me.json().settings.lastSeenRelease).toBe('0.10.0');
  });

  it('drops the retired dashboard.projectId from every settings write (PLQ-460)', async () => {
    const h = t.bearer(owner.token);
    const first = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { dashboard: { projectId: 'p-old', askAgentId: { o1: 'a1' } } } });
    expect(first.json().settings.dashboard).toEqual({ askAgentId: { o1: 'a1' } });
    const next = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { theme: 'light', dashboard: { projectId: 'p-old', widgets: [] } } });
    expect(next.json().settings.dashboard).toEqual({ widgets: [] });
    expect(next.json().settings.theme).toBe('light');
    const odd = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { dashboard: [1] } });
    expect(odd.statusCode).toBe(400);
  });

  it('issues, lists and revokes personal API tokens', async () => {
    const h = t.bearer(owner.token);
    const created = await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: h, payload: { name: 'MCP laptop' } });
    const { token, id } = created.json();
    expect((await t.auth.verifyToken(token))?.client).toBe('api');
    const minted = await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: t.bearer(token), payload: { name: 'copy that outlives a revoke' } });
    expect(minted.statusCode).toBe(403);
    const list = await t.app.inject({ url: '/api/me/tokens', headers: h });
    expect(list.json().tokens.map((x: { name: string }) => x.name)).toEqual(['MCP laptop']);
    await t.app.inject({ method: 'DELETE', url: `/api/me/tokens/${id}`, headers: h });
    expect(await t.auth.verifyToken(token)).toBeNull();
  });

  it('allows CORS from the Tauri webview but not from other origins', async () => {
    const preflight = (origin: string) =>
      t.app.inject({
        method: 'OPTIONS',
        url: '/api/me',
        headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization,x-hive-org' },
      });
    const ok = await preflight('tauri://localhost');
    expect(ok.headers['access-control-allow-origin']).toBe('tauri://localhost');
    expect((await preflight('http://tauri.localhost')).headers['access-control-allow-origin']).toBe('http://tauri.localhost');
    expect((await preflight('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows PUT/PATCH/DELETE preflights from the Tauri webview', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await t.app.inject({
        method: 'OPTIONS',
        url: '/api/team/settings',
        headers: { origin: 'tauri://localhost', 'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type,x-hive-org' },
      });
      expect(res.headers['access-control-allow-origin']).toBe('tauri://localhost');
      expect(String(res.headers['access-control-allow-methods']).split(/,\s*/)).toContain(method);
    }
  });

  it('stores only token hashes', async () => {
    const rows = await t.db<{ tokenHash: string }[]>`SELECT token_hash FROM sessions`;
    expect(rows.every((r) => /^[a-f0-9]{64}$/.test(r.tokenHash))).toBe(true);
    expect(rows.some((r) => r.tokenHash === owner.token)).toBe(false);
  });
});

describe('dev login disabled', () => {
  it('does not expose /auth/dev-login', async () => {
    const t = await createTestApp({ env: { ALLOW_DEV_LOGIN: '0' } });
    try {
      const res = await t.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'a@b.cd' } });
      expect(res.statusCode).toBe(404);
      expect((await t.app.inject({ url: '/auth/config' })).json()).toMatchObject({ devLogin: false, google: false });
    } finally {
      await t.close();
    }
  });
});

describe('Google OAuth flow', () => {
  let t: TestApp;
  let google: ReturnType<typeof fakeGoogle>;

  beforeAll(async () => {
    google = fakeGoogle({
      'code-ala': identity('ala@firma.example', 'sub-ala'),
      'code-jan': identity('jan@firma.example', 'sub-jan'),
      'code-evil': identity('evil@other.example', 'sub-evil'),
      'code-unverified': identity('nov@firma.example', 'sub-nov', false),
    });
    t = await createTestApp({ google: google.client, env: { HIVE_ALLOWED_DOMAINS: 'firma.example', ALLOW_DEV_LOGIN: '0' } });
  });
  afterAll(() => t.close());

  async function start(query: string) {
    const res = await t.app.inject({ url: `/auth/google/start?${query}` });
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location as string);
    return { state: location.searchParams.get('state')!, location, headers: { cookie: cookieFrom(res.headers['set-cookie']) } };
  }

  it('web: start → callback sets a session cookie and redirects to returnTo', async () => {
    const { state, location, headers } = await start('returnTo=/chat');
    expect(location.host).toBe('accounts.google.test');
    expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cb = await t.app.inject({ url: `/auth/google/callback?code=code-ala&state=${state}`, headers });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/chat');
    const sent = google.seen.at(-1)!;
    expect(createHash('sha256').update(sent.codeVerifier).digest('base64url')).toBe(location.searchParams.get('code_challenge'));
    expect(sent.redirectUri).toBe('http://localhost:3560/auth/google/callback');
    const me = await t.app.inject({ url: '/api/me', headers: { cookie: cookieFrom(cb.headers['set-cookie']) } });
    expect((me.json() as Me).orgs[0]!.role).toBe('owner');
  });

  it('web: a callback in a browser that did not start the login is refused and signs nobody in (PLQ-881)', async () => {
    const attacker = await start('');
    const before = google.seen.length;
    const victim = await start('');
    for (const headers of [{}, victim.headers, { cookie: `hive_oauth_state=${attacker.state}` }]) {
      const flow = await start('');
      const res = await t.app.inject({ url: `/auth/google/callback?code=code-jan&state=${flow.state}`, headers });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('not started in this browser');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    expect(google.seen).toHaveLength(before);
  });

  it('web: the state cookie is HttpOnly, short-lived, limited to the login routes and holds no state', async () => {
    const res = await t.app.inject({ url: '/auth/google/start' });
    const state = new URL(res.headers.location as string).searchParams.get('state')!;
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^hive_oauth_state=[a-f0-9]{64};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Path=/auth/google');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=600');
    expect(cookie).not.toContain(state);
  });

  it('web: a start on another host name moves to the host of the callback once, so the cookie is there', async () => {
    const res = await t.app.inject({ url: '/auth/google/start?returnTo=/chat', headers: { host: '127.0.0.1:5173' } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('http://localhost:3560/auth/google/start?canonical=1&returnTo=%2Fchat');
    expect(res.headers['set-cookie']).toBeUndefined();
    const behindProxy = await t.app.inject({ url: '/auth/google/start?canonical=1&returnTo=/chat', headers: { host: 'upstream:3560' } });
    expect(new URL(behindProxy.headers.location as string).host).toBe('accounts.google.test');
    expect(String(behindProxy.headers['set-cookie'])).toContain('hive_oauth_state=');
  });

  it('state is single use', async () => {
    const { state, headers } = await start('');
    await t.app.inject({ url: `/auth/google/callback?code=code-ala&state=${state}`, headers });
    const replay = await t.app.inject({ url: `/auth/google/callback?code=code-ala&state=${state}`, headers });
    expect(replay.statusCode).toBe(400);
  });

  it('desktop: deep link with one-time code, exchanged with PKCE verifier for a bearer token', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { state } = await start(`client=desktop&redirect=${encodeURIComponent('hive5://auth')}&challenge=${challenge}`);
    const cb = await t.app.inject({ url: `/auth/google/callback?code=code-jan&state=${state}` });
    expect(cb.statusCode).toBe(200);
    const deepLink = /href="(hive5:\/\/auth[^"]+)"/.exec(cb.body)![1]!.replace(/&amp;/g, '&');
    const code = new URL(deepLink).searchParams.get('code')!;
    expect(cb.headers['set-cookie']).toBeUndefined();

    const wrong = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code, verifier: randomBytes(32).toString('base64url') } });
    expect(wrong.statusCode).toBe(401);
    const after = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code, verifier } });
    expect(after.statusCode).toBe(401);

    const second = await start(`client=desktop&redirect=${encodeURIComponent('hive5://auth')}&challenge=${challenge}`);
    const cb2 = await t.app.inject({ url: `/auth/google/callback?code=code-jan&state=${second.state}` });
    const code2 = new URL(/href="(hive5:\/\/auth[^"]+)"/.exec(cb2.body)![1]!.replace(/&amp;/g, '&')).searchParams.get('code')!;
    const ok = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code: code2, verifier } });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as AuthTokenResponse).token).toMatch(/^hive_/);
  });

  it('desktop loopback: redirects to 127.0.0.1 with code; exchange works once', async () => {
    const noPkce = await t.app.inject({ url: `/auth/google/start?client=desktop&redirect=${encodeURIComponent('http://127.0.0.1:53111/cb')}` });
    expect(noPkce.statusCode).toBe(400);
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { state } = await start(`client=desktop&redirect=${encodeURIComponent('http://127.0.0.1:53111/cb')}&challenge=${challenge}`);
    const cb = await t.app.inject({ url: `/auth/google/callback?code=code-jan&state=${state}` });
    expect(cb.statusCode).toBe(302);
    const location = new URL(cb.headers.location as string);
    expect(location.origin).toBe('http://127.0.0.1:53111');
    const code = location.searchParams.get('code')!;
    const ok = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code, verifier } });
    expect(ok.statusCode).toBe(200);
    const { token, user } = ok.json() as AuthTokenResponse;
    expect(user.email).toBe('jan@firma.example');
    const me = await t.app.inject({ url: '/api/me', headers: t.bearer(token) });
    expect((me.json() as Me).orgs[0]!.role).toBe('member');
    expect((await t.auth.verifyToken(token))?.client).toBe('desktop');
    const again = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code, verifier } });
    expect(again.statusCode).toBe(401);
  });

  it('rejects disallowed native redirects', async () => {
    const res = await t.app.inject({ url: `/auth/google/start?client=desktop&redirect=${encodeURIComponent('https://evil.example/cb')}` });
    expect(res.statusCode).toBe(400);
  });

  it('enforces the allowlist and verified e-mail', async () => {
    const a = await start('');
    const denied = await t.app.inject({ url: `/auth/google/callback?code=code-evil&state=${a.state}`, headers: a.headers });
    expect(denied.statusCode).toBe(403);
    expect(denied.body).toContain('has no access');
    const b = await start(`client=desktop&redirect=${encodeURIComponent('hive5://auth')}&challenge=${'a'.repeat(43)}`);
    const unverified = await t.app.inject({ url: `/auth/google/callback?code=code-unverified&state=${b.state}` });
    expect(unverified.body).toContain('hive5://auth?error=unverified');
    const users = await t.db<{ email: string }[]>`SELECT email FROM users ORDER BY email`;
    expect(users.map((u) => u.email)).toEqual(['ala@firma.example', 'jan@firma.example']);
  });

  it('cancelled consent returns an error to the native client', async () => {
    const { state } = await start(`client=desktop&redirect=${encodeURIComponent('http://127.0.0.1:5000/cb')}&challenge=${'a'.repeat(43)}`);
    const res = await t.app.inject({ url: `/auth/google/callback?error=access_denied&state=${state}` });
    expect(res.body).toContain('error=access_denied');
  });
});
