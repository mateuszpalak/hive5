import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Me, OrgInviteResponse, OrgInvitesResponse, OrgMembersResponse } from '@hive/contracts';
import type { GoogleIdentity, GoogleOAuth } from '../src/core/auth/google.ts';
import { hashPassword } from '../src/core/auth/passwords.ts';
import { createTestApp, type TestApp } from './helpers.ts';

function fakeGoogle(identities: Record<string, GoogleIdentity>): GoogleOAuth {
  return {
    authorizationUrl: ({ state }) => `https://accounts.google.test/auth?state=${state}`,
    async exchangeCode({ code }) {
      const id = identities[code];
      if (!id) throw new Error('bad code');
      return id;
    },
  };
}

const identity = (email: string): GoogleIdentity => ({ sub: `sub-${email}`, email, emailVerified: true, name: email.split('@')[0]!, picture: null, hd: null });

const cookieFrom = (setCookie: string | string[] | undefined) => (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(';')[0] ?? '';

describe('org invites (Google login, allowlist firma.example only)', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let orgId: string;
  const emails = [
    'owner@firma.example',
    'gosc@mail.example',
    'admin2@mail.example',
    'stary@mail.example',
    'odwolany@mail.example',
    'czlonek@firma.example',
    'obcy@mail.example',
    'dawny@mail.example',
    'przejete@mail.example',
  ];

  beforeAll(async () => {
    const google = fakeGoogle(Object.fromEntries(emails.map((e) => [`code-${e}`, identity(e)])));
    t = await createTestApp({ google, env: { HIVE_ALLOWED_DOMAINS: 'firma.example', ALLOW_DEV_LOGIN: '0' } });
    const first = await googleLogin('owner@firma.example');
    expect(first.statusCode).toBe(302);
    owner = await bearerFor('owner@firma.example');
    orgId = (await me(owner.token)).orgs[0]!.id;
  });
  afterAll(() => t.close());

  async function googleLogin(email: string) {
    const start = await t.app.inject({ url: '/auth/google/start' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    return t.app.inject({ url: `/auth/google/callback?code=code-${email}&state=${state}`, headers: { cookie: cookieFrom(start.headers['set-cookie']) } });
  }

  async function bearerFor(email: string): Promise<AuthTokenResponse> {
    const verifier = 'v'.repeat(43);
    const s256 = createHash('sha256').update(verifier).digest('base64url');
    const start = await t.app.inject({ url: `/auth/google/start?client=desktop&redirect=${encodeURIComponent('http://127.0.0.1:5000/cb')}&challenge=${s256}` });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const cb = await t.app.inject({ url: `/auth/google/callback?code=code-${email}&state=${state}` });
    if (cb.statusCode !== 302) throw new Error(`login of ${email} failed: ${cb.statusCode} ${cb.body}`);
    const code = new URL(cb.headers.location as string).searchParams.get('code')!;
    const res = await t.app.inject({ method: 'POST', url: '/auth/exchange', payload: { code, verifier } });
    return res.json() as AuthTokenResponse;
  }

  async function me(token: string): Promise<Me> {
    return (await t.app.inject({ url: '/api/me', headers: t.bearer(token) })).json() as Me;
  }

  const invite = (token: string, email: string, role?: 'member' | 'admin') =>
    t.app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites`, headers: t.bearer(token), payload: { email, ...(role ? { role } : {}) } });

  it('the first Google login of a password account clears the password and signs out its sessions (PLQ-858)', async () => {
    const sent = (await invite(owner.token, 'przejete@mail.example')).json() as OrgInviteResponse;
    const password = 'a long enough password';
    const signup = await t.app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'przejete@mail.example', name: 'P', password, inviteToken: sent.inviteToken, client: 'desktop' },
    });
    expect(signup.statusCode, signup.body).toBe(200);
    const early = signup.json() as AuthTokenResponse;
    expect((await googleLogin('przejete@mail.example')).statusCode).toBe(302);
    expect((await t.app.inject({ url: '/api/me', headers: t.bearer(early.token) })).statusCode).toBe(401);
    const login = () => t.app.inject({ method: 'POST', url: '/api/auth/password', payload: { email: 'przejete@mail.example', password } });
    expect((await login()).statusCode).toBe(401);
    const audit = await t.db`SELECT 1 FROM audit_log WHERE actor_id = ${early.user.id} AND action = 'auth.password.cleared'`;
    expect(audit).toHaveLength(1);

    await t.db`UPDATE users SET password_hash = (SELECT ${await hashPassword(password)}::text) WHERE id = ${early.user.id}`;
    expect((await googleLogin('przejete@mail.example')).statusCode).toBe(302);
    expect((await login()).statusCode).toBe(200);
  });

  it('without an invite, an e-mail outside the allowlist is rejected', async () => {
    const res = await googleLogin('obcy@mail.example');
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('has no access');
  });

  it('an admin invites; the invited person signs in without the allowlist and joins with the role', async () => {
    const res = await invite(owner.token, ' Gosc@Mail.example ');
    expect(res.statusCode).toBe(201);
    const body = res.json() as OrgInviteResponse;
    expect(body.invite).toMatchObject({ email: 'gosc@mail.example', role: 'member', expired: false, invitedBy: { id: owner.user.id } });
    expect(body.serverUrl).toBe('http://localhost:3560');
    const list = (await t.app.inject({ url: `/api/orgs/${orgId}/invites`, headers: t.bearer(owner.token) })).json() as OrgInvitesResponse;
    expect(list.invites.map((i) => i.email)).toEqual(['gosc@mail.example']);

    const login = await googleLogin('gosc@mail.example');
    expect(login.statusCode).toBe(302);
    const guest = (await t.app.inject({ url: '/api/me', headers: { cookie: cookieFrom(login.headers['set-cookie']) } })).json() as Me;
    expect(guest.orgs).toEqual([expect.objectContaining({ id: orgId, role: 'member' })]);
    const after = (await t.app.inject({ url: `/api/orgs/${orgId}/invites`, headers: t.bearer(owner.token) })).json() as OrgInvitesResponse;
    expect(after.invites).toEqual([]);
    const [row] = await t.db<{ status: string; acceptedBy: string | null }[]>`SELECT status, accepted_by FROM org_invites WHERE email = 'gosc@mail.example'`;
    expect(row).toMatchObject({ status: 'accepted', acceptedBy: guest.user.id });
  });

  it('the invited role is applied (admin)', async () => {
    expect((await invite(owner.token, 'admin2@mail.example', 'admin')).statusCode).toBe(201);
    const admin2 = await bearerFor('admin2@mail.example');
    expect((await me(admin2.token)).orgs[0]).toMatchObject({ id: orgId, role: 'admin' });
    expect((await invite(admin2.token, 'nowy@mail.example')).statusCode).toBe(201);
  });

  it('only owners and admins invite, list, resend and revoke', async () => {
    const member = await bearerFor('czlonek@firma.example');
    expect((await me(member.token)).orgs[0]!.role).toBe('member');
    expect((await invite(member.token, 'x@mail.example')).statusCode).toBe(403);
    expect((await t.app.inject({ url: `/api/orgs/${orgId}/invites`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    const [pending] = await t.db<{ id: string }[]>`SELECT id FROM org_invites WHERE email = 'nowy@mail.example'`;
    expect((await t.app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites/${pending!.id}/resend`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/invites/${pending!.id}`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    expect((await invite(owner.token, 'y@mail.example', 'owner' as never)).statusCode).toBe(400);
  });

  it('refuses duplicate invites and invites for members', async () => {
    expect((await invite(owner.token, 'nowy@mail.example')).statusCode).toBe(409);
    expect((await invite(owner.token, 'czlonek@firma.example')).statusCode).toBe(409);
    expect((await invite(owner.token, 'not-an-email')).statusCode).toBe(400);
  });

  it('an expired invite is rejected at login; resending renews it', async () => {
    const created = (await invite(owner.token, 'stary@mail.example')).json() as OrgInviteResponse;
    await t.db`UPDATE org_invites SET expires_at = now() - interval '1 minute' WHERE id = ${created.invite.id}`;
    const list = (await t.app.inject({ url: `/api/orgs/${orgId}/invites`, headers: t.bearer(owner.token) })).json() as OrgInvitesResponse;
    expect(list.invites.find((i) => i.id === created.invite.id)?.expired).toBe(true);
    expect((await googleLogin('stary@mail.example')).statusCode).toBe(403);

    const resent = await t.app.inject({ method: 'POST', url: `/api/orgs/${orgId}/invites/${created.invite.id}/resend`, headers: t.bearer(owner.token) });
    expect(resent.statusCode).toBe(200);
    expect((resent.json() as OrgInviteResponse).invite.expired).toBe(false);
    expect((await googleLogin('stary@mail.example')).statusCode).toBe(302);
  });

  it('inviting an e-mail whose invite expired renews that invite', async () => {
    const created = (await invite(owner.token, 'renew@mail.example')).json() as OrgInviteResponse;
    await t.db`UPDATE org_invites SET expires_at = now() - interval '1 minute' WHERE id = ${created.invite.id}`;
    const again = await invite(owner.token, 'renew@mail.example', 'admin');
    expect(again.statusCode).toBe(201);
    expect((again.json() as OrgInviteResponse).invite).toMatchObject({ id: created.invite.id, role: 'admin', expired: false });
  });

  it('a revoked invite is rejected at login', async () => {
    const created = (await invite(owner.token, 'odwolany@mail.example')).json() as OrgInviteResponse;
    const del = await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/invites/${created.invite.id}`, headers: t.bearer(owner.token) });
    expect(del.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/invites/${created.invite.id}`, headers: t.bearer(owner.token) })).statusCode).toBe(404);
    const res = await googleLogin('odwolany@mail.example');
    expect(res.statusCode).toBe(403);
    const users = await t.db`SELECT 1 FROM users WHERE email = 'odwolany@mail.example'`;
    expect(users).toHaveLength(0);
  });

  it('a membership that came only from the allowlist does not admit an address that is off the allowlist', async () => {
    const [legacy] = await t.db<{ id: string }[]>`INSERT INTO users (email, name) VALUES ('dawny@mail.example', 'dawny') RETURNING id`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${orgId}, ${legacy!.id}, 'member')`;
    expect((await googleLogin('dawny@mail.example')).statusCode).toBe(403);
  });

  it('removes a member: sessions end and the allowlist does not add them back', async () => {
    const member = await bearerFor('czlonek@firma.example');
    const members = (await t.app.inject({ url: `/api/orgs/${orgId}/members`, headers: t.bearer(owner.token) })).json() as OrgMembersResponse;
    const target = members.members.find((m) => m.user.email === 'czlonek@firma.example')!;
    const admin2 = members.members.find((m) => m.user.email === 'admin2@mail.example')!;

    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/members/${admin2.userId}`, headers: t.bearer(member.token) })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/members/${owner.user.id}`, headers: t.bearer(owner.token) })).statusCode).toBe(400);
    const admin2Token = await bearerFor('admin2@mail.example');
    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/members/${owner.user.id}`, headers: t.bearer(admin2Token.token) })).statusCode).toBe(403);

    const del = await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/members/${target.userId}`, headers: t.bearer(admin2Token.token) });
    expect(del.statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/me', headers: t.bearer(member.token) })).statusCode).toBe(401);
    expect((await googleLogin('czlonek@firma.example')).statusCode).toBe(403);
    expect((await invite(owner.token, 'czlonek@firma.example')).statusCode).toBe(201);
    const back = await bearerFor('czlonek@firma.example');
    expect((await me(back.token)).orgs[0]).toMatchObject({ id: orgId, role: 'member' });
  });
});
