import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Me, OrgMemberResponse, OrgMembersResponse, User } from '@hive/contracts';
import { updateProfileBodySchema } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

describe('person profiles', () => {
  let t: TestApp;
  let ala: AuthTokenResponse;
  let bartek: AuthTokenResponse;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestApp();
    ala = await t.login('ala@example.com', 'Ala Kowalska');
    bartek = await t.login('bartek@example.com', 'Bartek Nowak');
    orgId = ((await t.app.inject({ url: '/api/me', headers: t.bearer(ala.token) })).json() as Me).orgs[0]!.id;
  });
  afterAll(() => t.close());

  const patch = (token: string, payload: unknown) => t.app.inject({ method: 'PATCH', url: '/api/me/profile', headers: t.bearer(token), payload: payload as object });

  it('starts empty and saves the profile fields', async () => {
    const me = (await t.app.inject({ url: '/api/me', headers: t.bearer(ala.token) })).json() as Me;
    expect(me.user).toMatchObject({ title: '', timezone: null, statusEmoji: null, statusText: '', avatarCustom: false });

    const events: unknown[] = [];
    const off = t.bus.on('user.profile.changed', (p) => void events.push(p));
    const res = await patch(ala.token, { name: '  Ala K. ', title: 'Frontend developer', timezone: 'Europe/Warsaw', statusEmoji: '🌴', statusText: 'Na urlopie do piątku' });
    expect(res.statusCode).toBe(200);
    const user = (res.json() as { user: User }).user;
    expect(user).toMatchObject({ name: 'Ala K.', title: 'Frontend developer', timezone: 'Europe/Warsaw', statusEmoji: '🌴', statusText: 'Na urlopie do piątku' });
    await t.bus.idle();
    off();
    expect(events).toHaveLength(1);

    // partial patch leaves the other fields alone; null clears
    const cleared = (await patch(ala.token, { statusEmoji: null, statusText: '' })).json() as { user: User };
    expect(cleared.user).toMatchObject({ title: 'Frontend developer', statusEmoji: null, statusText: '', timezone: 'Europe/Warsaw' });
  });

  it('validates the patch', async () => {
    expect((await patch(ala.token, {})).statusCode).toBe(400);
    expect((await patch(ala.token, { name: '   ' })).statusCode).toBe(400);
    expect((await patch(ala.token, { timezone: 'Mars/Olympus' })).statusCode).toBe(400);
    expect((await patch(ala.token, { avatarEmoji: 'abc' })).statusCode).toBe(400);
    expect((await patch(ala.token, { title: 'x'.repeat(81) })).statusCode).toBe(400);
    expect((await patch(ala.token, { email: 'evil@example.com' })).statusCode).toBe(400);
    expect(updateProfileBodySchema.safeParse({ statusEmoji: '🇵🇱' }).success).toBe(true);
    expect(updateProfileBodySchema.safeParse({ statusEmoji: '<img>' }).success).toBe(false);
  });

  it('F11: a status with an expiry clears itself', async () => {
    const at = new Date(Date.now() + 60 * 60_000).toISOString();
    const set = (await patch(ala.token, { statusEmoji: '📅', statusText: 'Na spotkaniu', statusExpiresAt: at })).json() as { user: User };
    expect(set.user).toMatchObject({ statusEmoji: '📅', statusText: 'Na spotkaniu' });
    expect(new Date(set.user.statusExpiresAt!).toISOString()).toBe(at);
    // the past and „in two years” are refused
    expect((await patch(ala.token, { statusExpiresAt: new Date(Date.now() - 3_600_000).toISOString() })).statusCode).toBe(400);
    expect((await patch(ala.token, { statusExpiresAt: new Date(Date.now() + 2 * 366 * 864e5).toISOString() })).statusCode).toBe(400);

    // once it passes, every read shows no status (me, members, the profile)
    await t.db`UPDATE users SET status_expires_at = now() - interval '1 second' WHERE id = ${ala.user.id}`;
    const me = (await t.app.inject({ url: '/api/me', headers: t.bearer(ala.token) })).json() as Me;
    expect(me.user).toMatchObject({ statusEmoji: null, statusText: '', statusExpiresAt: null });
    const members = (await t.app.inject({ url: `/api/orgs/${orgId}/members`, headers: t.bearer(bartek.token) })).json() as OrgMembersResponse;
    expect(members.members.find((m) => m.userId === ala.user.id)!.user).toMatchObject({ statusEmoji: null, statusText: '' });

    // a new status without an expiry lasts until changed (the old expiry does not carry over)
    await patch(ala.token, { statusEmoji: '📅', statusText: 'Jutro', statusExpiresAt: at });
    const fresh = (await patch(ala.token, { statusEmoji: '🎧', statusText: 'Praca w skupieniu' })).json() as { user: User };
    expect(fresh.user).toMatchObject({ statusEmoji: '🎧', statusText: 'Praca w skupieniu', statusExpiresAt: null });
    await patch(ala.token, { statusEmoji: null, statusText: '' });
  });

  it('keeps a chosen name and avatar when the identity provider signs the person in again', async () => {
    await t.identity.upsertUser({ email: 'bartek@example.com', name: 'Bartek Nowak', avatarUrl: 'https://example.com/b1.jpg' });
    await patch(bartek.token, { name: 'Bartosz', avatarEmoji: '🦊' });
    const again = await t.identity.upsertUser({ email: 'bartek@example.com', name: 'Bartek Nowak', avatarUrl: 'https://example.com/b2.jpg' });
    expect(again).toMatchObject({ name: 'Bartosz', avatarUrl: '🦊', avatarCustom: true });

    // back to the (latest) Google photo
    const reset = (await patch(bartek.token, { avatarEmoji: null })).json() as { user: User };
    expect(reset.user).toMatchObject({ avatarUrl: 'https://example.com/b2.jpg', avatarCustom: false });
    const next = await t.identity.upsertUser({ email: 'bartek@example.com', avatarUrl: 'https://example.com/b3.jpg' });
    expect(next.avatarUrl).toBe('https://example.com/b3.jpg');
  });

  it('shows a member profile to the org and 404s for strangers', async () => {
    const res = await t.app.inject({ url: `/api/orgs/${orgId}/members/${ala.user.id}`, headers: t.bearer(bartek.token) });
    expect(res.statusCode).toBe(200);
    const { member } = res.json() as OrgMemberResponse;
    expect(member).toMatchObject({ userId: ala.user.id, role: 'owner', online: false, user: { name: 'Ala K.', title: 'Frontend developer', email: 'ala@example.com' } });

    const list = (await t.app.inject({ url: `/api/orgs/${orgId}/members`, headers: t.bearer(bartek.token) })).json() as OrgMembersResponse;
    expect(list.members.find((m) => m.userId === ala.user.id)?.user.title).toBe('Frontend developer');

    const missing = await t.app.inject({ url: `/api/orgs/${orgId}/members/00000000-0000-0000-0000-000000000000`, headers: t.bearer(bartek.token) });
    expect(missing.statusCode).toBe(404);
    const bad = await t.app.inject({ url: `/api/orgs/${orgId}/members/nope`, headers: t.bearer(bartek.token) });
    expect(bad.statusCode).toBe(400);
  });
});
