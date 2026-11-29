import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HiveEventMap, InboxQuery, Message, Reminder } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { EventMeta } from '../../sdk.ts';
import { mentionMarkup } from './mentions.ts';
import { resolveReminderPreset } from './presets.ts';
import type { Chat } from './service.ts';
import type { ChannelSummary, ChatNotificationHints } from './types.ts';

/** PLAN §15.1 p.2 (reminders), p.5 (temporary channels), p.6 (quiet notifications). */

let t: TestApp;
let chat: Chat;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let cid: { token: string; id: string };
let orgId: string;

type Notification = HiveEventMap['notification']['notification'] & Partial<ChatNotificationHints>;
const notifications: { to: string[]; n: Notification }[] = [];

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const settle = () => new Promise((r) => setTimeout(r, 40));
const notifsFor = (userId: string) => notifications.filter((x) => x.to.includes(userId)).map((x) => x.n);
function audienceUsers(meta: EventMeta): string[] {
  const list = Array.isArray(meta.audience) ? meta.audience : meta.audience ? [meta.audience] : [];
  return list.flatMap((a) => ('users' in a ? a.users : []));
}

async function newChannel(name: string, extra: Record<string, unknown> = {}): Promise<ChannelSummary> {
  const res = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
    name,
    members: [
      { kind: 'user', id: bob.id },
      { kind: 'user', id: cid.id },
    ],
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.channel;
}

async function post(token: string, channelId: string, body: string, extra: Record<string, unknown> = {}): Promise<Message> {
  const res = await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra });
  expect(res.status).toBe(201);
  return res.body.message;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  const c = await t.login('cid@example.com', 'Cyprian Wiśniewski');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  cid = { token: c.token, id: c.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  chat = t.services.get('chat') as unknown as Chat;
  t.bus.on('notification', (p, meta) => void notifications.push({ to: audienceUsers(meta), n: p.notification as Notification }));
});

afterAll(() => t.close());

// ---------------------------------------------------------------------------------------------

describe('reminder presets (time zones)', () => {
  it('resolves relative presets from now', () => {
    const now = new Date('2026-11-26T10:00:00Z');
    expect(resolveReminderPreset('20m', now, 'Europe/Warsaw')!.toISOString()).toBe('2026-11-26T10:20:00.000Z');
    expect(resolveReminderPreset('1h', now)!.toISOString()).toBe('2026-11-26T11:00:00.000Z');
    expect(resolveReminderPreset('3h', now)!.toISOString()).toBe('2026-11-26T13:00:00.000Z');
    expect(resolveReminderPreset('custom', now)).toBeNull();
  });

  it('„jutro 9:00” and „przyszły tydzień” are 9:00 in the person’s zone', () => {
    // Thursday 26 Nov 2026, 23:30 in Warsaw (UTC+1) = 22:30 UTC
    const now = new Date('2026-11-26T22:30:00Z');
    expect(resolveReminderPreset('tomorrow', now, 'Europe/Warsaw')!.toISOString()).toBe('2026-11-27T08:00:00.000Z');
    // same instant in New York is still Thursday 17:30 → Friday 9:00 EST (UTC-5)
    expect(resolveReminderPreset('tomorrow', now, 'America/New_York')!.toISOString()).toBe('2026-11-27T14:00:00.000Z');
    // next Monday 9:00 Warsaw
    expect(resolveReminderPreset('next_week', now, 'Europe/Warsaw')!.toISOString()).toBe('2026-11-30T08:00:00.000Z');
    // on a Monday: a week ahead
    expect(resolveReminderPreset('next_week', new Date('2026-11-30T07:00:00Z'), 'Europe/Warsaw')!.toISOString()).toBe('2026-12-07T08:00:00.000Z');
    // Sunday → tomorrow (Monday)
    expect(resolveReminderPreset('next_week', new Date('2026-11-29T12:00:00Z'), 'Europe/Warsaw')!.toISOString()).toBe('2026-11-30T08:00:00.000Z');
  });

  it('handles DST changes and unknown zones', () => {
    // Saturday 28 Mar 2026 in Warsaw; tomorrow (29 Mar) is the switch to CEST (UTC+2)
    expect(resolveReminderPreset('tomorrow', new Date('2026-03-28T12:00:00Z'), 'Europe/Warsaw')!.toISOString()).toBe('2026-03-29T07:00:00.000Z');
    // unknown zone → default (Europe/Warsaw)
    expect(resolveReminderPreset('tomorrow', new Date('2026-11-26T10:00:00Z'), 'Mars/Olympus')!.toISOString()).toBe('2026-11-27T08:00:00.000Z');
  });
});

// ---------------------------------------------------------------------------------------------

describe('reminders', () => {
  let channelId: string;
  let message: Message;
  beforeAll(async () => {
    channelId = (await newChannel('przypomnienia')).id;
    message = await post(bob.token, channelId, `Przejrzyj proszę PR ${mentionMarkup('user', ala.id, 'Ala')}`);
  });

  it('creates a reminder on a message from a preset in the person’s zone, private to the owner', async () => {
    const res = await api<{ reminder: Reminder }>('POST', '/reminders', ala.token, {
      target: { kind: 'message', channelId, messageId: message.id },
      preset: 'tomorrow',
      timeZone: 'America/New_York',
    });
    expect(res.status).toBe(201);
    const r = res.body.reminder;
    expect(r).toMatchObject({ userId: ala.id, status: 'pending', target: { kind: 'message', channelId, messageId: message.id, threadId: null } });
    expect(new Date(r.remindAt).getUTCHours()).toBe(14); // 9:00 EST
    expect(r.preview).toMatchObject({ channelName: '#przypomnienia', authorName: 'Bob Nowak' });
    expect(r.preview!.excerpt).toContain('Przejrzyj proszę PR @Ala');
    expect(r.preview!.link).toBe(`/chat/${channelId}?message=${message.id}`);

    const mine = await api<{ reminders: Reminder[]; summary: { due: number; next: string | null } }>('GET', '/reminders', ala.token);
    expect(mine.body.reminders.map((x) => x.id)).toContain(r.id);
    expect(mine.body.summary.next).not.toBeNull();
    // nobody else sees it
    expect((await api('GET', `/reminders/${r.id}`, bob.token)).status).toBe(404);
    expect((await api('POST', `/reminders/${r.id}/complete`, bob.token)).status).toBe(404);
    expect((await api('DELETE', `/reminders/${r.id}`, bob.token)).status).toBe(404);
    expect((await api<{ reminders: Reminder[] }>('GET', '/reminders', bob.token)).body.reminders).toEqual([]);
    await api('DELETE', `/reminders/${r.id}`, ala.token);
  });

  it('validates notes, times and targets', async () => {
    const soon = new Date(Date.now() + 3600_000).toISOString();
    expect((await api('POST', '/reminders', ala.token, { target: { kind: 'note' }, note: '  ', remindAt: soon })).status).toBe(400);
    expect((await api('POST', '/reminders', ala.token, { target: { kind: 'note' }, note: 'x', remindAt: '2020-01-01T00:00:00Z' })).status).toBe(400);
    expect((await api('POST', '/reminders', ala.token, { target: { kind: 'note' }, note: 'x' })).status).toBe(400);
    expect((await api('POST', '/reminders', ala.token, { target: { kind: 'note' }, note: 'x', preset: '1h', timeZone: 'Nie/Strefa' })).status).toBe(400);
    // a private channel Ala is not in
    const secret = (await api<{ channel: ChannelSummary }>('POST', '/channels', bob.token, { name: 'sekret-rem', kind: 'private' })).body.channel.id;
    const hidden = await post(bob.token, secret, 'tajne');
    expect((await api('POST', '/reminders', ala.token, { target: { kind: 'message', channelId: secret, messageId: hidden.id }, remindAt: soon })).status).toBe(404);
  });

  it('fires when due, notifies only the owner and stays due until handled', async () => {
    const note = await api<{ reminder: Reminder }>('POST', '/reminders', ala.token, { target: { kind: 'note' }, note: 'Zadzwonić do klienta', preset: '20m', timeZone: 'Europe/Warsaw' });
    expect(note.status).toBe(201);
    const id = note.body.reminder.id;
    const fired = t.bus.waitFor('reminder.fired', (p) => p.reminder.id === id);
    chat.reminders.now = () => new Date(Date.now() + 25 * 60_000);
    try {
      const out = await chat.reminders.fireDue();
      expect(out.map((r) => r.id)).toContain(id);
      await fired;
      // a second tick does not fire again
      expect((await chat.reminders.fireDue()).map((r) => r.id)).not.toContain(id);
    } finally {
      chat.reminders.now = () => new Date();
    }
    await settle();
    const n = notifsFor(ala.id).find((x) => x.kind === 'reminder' && x.body === 'Zadzwonić do klienta');
    expect(n).toMatchObject({ title: 'Przypomnienie', link: '/chat/reminders' });
    expect(notifsFor(bob.id).some((x) => x.kind === 'reminder')).toBe(false);

    const due = await api<{ reminders: Reminder[]; summary: { due: number } }>('GET', '/reminders?status=due', ala.token);
    expect(due.body.reminders.map((r) => r.id)).toEqual([id]);
    expect(due.body.summary.due).toBe(1);
    // service for other modules (dashboard inbox)
    const svc = await t.services.get('chat').reminders!.due({ userId: ala.id, orgId });
    expect(svc.due).toBe(1);
    expect(svc.items[0]!.id).toBe(id);

    // snooze with a preset → pending again
    const snoozed = await api<{ reminder: Reminder }>('POST', `/reminders/${id}/snooze`, ala.token, { preset: '1h' });
    expect(snoozed.body.reminder).toMatchObject({ status: 'pending', snoozeCount: 1, firedAt: null });
    expect((await api<{ summary: { due: number } }>('GET', '/reminders', ala.token)).body.summary.due).toBe(0);
    // complete → done (listed under done)
    const done = await api<{ reminder: Reminder }>('POST', `/reminders/${id}/complete`, ala.token);
    expect(done.body.reminder.status).toBe('done');
    expect(done.body.reminder.completedAt).not.toBeNull();
    expect((await api<{ reminders: Reminder[] }>('GET', '/reminders?status=done', ala.token)).body.reminders.map((r) => r.id)).toContain(id);
    // reopen with a new time via PATCH, then delete
    const reopened = await api<{ reminder: Reminder }>('PATCH', `/reminders/${id}`, ala.token, { remindAt: new Date(Date.now() + 7200_000).toISOString(), note: 'Zadzwonić jutro' });
    expect(reopened.body.reminder).toMatchObject({ status: 'pending', note: 'Zadzwonić jutro' });
    const deleted = t.bus.waitFor('reminder.changed', (p) => p.reminder.id === id && p.change === 'deleted');
    expect((await api('DELETE', `/reminders/${id}`, ala.token)).status).toBe(204);
    await deleted;
    expect((await api('GET', `/reminders/${id}`, ala.token)).status).toBe(404);
  });

  it('contributes due reminders to the inbox and the dashboard', async () => {
    const r = (
      await api<{ reminder: Reminder }>('POST', '/reminders', ala.token, {
        target: { kind: 'message', channelId, messageId: message.id },
        note: 'odpisać',
        remindAt: new Date(Date.now() + 1000).toISOString(),
      })
    ).body.reminder;
    chat.reminders.now = () => new Date(Date.now() + 5000);
    try {
      await chat.reminders.fireDue();
    } finally {
      chat.reminders.now = () => new Date();
    }
    const q: InboxQuery = { orgId, userId: ala.id, role: 'owner', filter: 'all', projectId: null, limit: 50 };
    const items = await chat.reminders.inbox().collect(q);
    const item = items.find((i) => i.id === `reminder:${r.id}`)!;
    expect(item).toMatchObject({
      kind: 'reminder',
      conversationId: `reminder:${r.id}`,
      unread: true,
      tags: ['reminders'],
      preview: 'odpisać',
      reply: { kind: 'message', channelId, threadId: message.id },
    });
    expect(await chat.reminders.inbox().collect({ ...q, filter: 'mentions' })).toEqual([]);
    expect(await chat.reminders.inbox().collect({ ...q, userId: bob.id })).toEqual([]);
    const dash = await chat.reminders.dashboard().collect({ orgId, userId: ala.id, role: 'owner', projectId: null } as never);
    expect(dash.counters?.reminders?.due).toBeGreaterThanOrEqual(1);
    await api('DELETE', `/reminders/${r.id}`, ala.token);
  });

  it('cancels reminders of a deleted message and hides previews when access is lost', async () => {
    const m = await post(bob.token, channelId, 'do usunięcia');
    const r = (await api<{ reminder: Reminder }>('POST', '/reminders', ala.token, { target: { kind: 'message', channelId, messageId: m.id }, preset: '3h' })).body.reminder;
    expect((await api('DELETE', `/messages/${m.id}`, bob.token)).status).toBe(204);
    expect((await api<{ reminder: Reminder }>('GET', `/reminders/${r.id}`, ala.token)).body.reminder.status).toBe('cancelled');

    const priv = (await api<{ channel: ChannelSummary }>('POST', '/channels', bob.token, { name: 'prywatny-rem', kind: 'private', members: [{ kind: 'user', id: ala.id }] })).body.channel.id;
    const pm = await post(bob.token, priv, 'tylko dla członków');
    const pr = (await api<{ reminder: Reminder }>('POST', '/reminders', ala.token, { target: { kind: 'message', channelId: priv, messageId: pm.id }, preset: '3h' })).body.reminder;
    expect(pr.preview?.excerpt).toBe('tylko dla członków');
    expect((await api('DELETE', `/channels/${priv}/members/user/${ala.id}`, bob.token)).status).toBe(204);
    expect((await api<{ reminder: Reminder }>('GET', `/reminders/${pr.id}`, ala.token)).body.reminder.preview).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

describe('temporary channels', () => {
  it('creates a channel with a TTL and shows when it expires', async () => {
    const c = await newChannel('incydent-42', { ttlDays: 3 });
    expect(c).toMatchObject({ ephemeral: true, ttlDays: 3, archiveReason: null });
    const left = new Date(c.expiresAt!).getTime() - Date.now();
    expect(left).toBeGreaterThan(3 * 86_400_000 - 60_000);
    expect(left).toBeLessThanOrEqual(3 * 86_400_000 + 1000);
    expect((await api('POST', '/channels', ala.token, { name: 'zly-ttl', ttlDays: 0 })).status).toBe(400);
    const perm = await newChannel('stały');
    expect(perm).toMatchObject({ ephemeral: false, ttlDays: null, expiresAt: null });
    expect((await api('POST', `/channels/${perm.id}/extend`, ala.token)).status).toBe(400);
  });

  it('activity and „Przedłuż” restart the countdown; only managers change the length', async () => {
    const c = await newChannel('pr-17', { ttlDays: 2 });
    const before = c.lastActivityAt!;
    await new Promise((r) => setTimeout(r, 15));
    await post(bob.token, c.id, 'ruch na kanale');
    const after = (await api<{ channel: ChannelSummary }>('GET', `/channels/${c.id}`, ala.token)).body.channel;
    expect(after.lastActivityAt! > before).toBe(true);

    const ext = await api<{ channel: ChannelSummary }>('POST', `/channels/${c.id}/extend`, bob.token, {});
    expect(ext.status).toBe(200);
    expect(ext.body.channel.ttlDays).toBe(2);
    expect((await api('POST', `/channels/${c.id}/extend`, bob.token, { ttlDays: 30 })).status).toBe(403);
    const longer = await api<{ channel: ChannelSummary }>('POST', `/channels/${c.id}/extend`, ala.token, { ttlDays: 14 });
    expect(longer.body.channel.ttlDays).toBe(14);
    // settings: make it permanent, then temporary again
    expect((await api<{ channel: ChannelSummary }>('PATCH', `/channels/${c.id}`, ala.token, { ttlDays: null })).body.channel).toMatchObject({ ephemeral: false, expiresAt: null });
    expect((await api<{ channel: ChannelSummary }>('PATCH', `/channels/${c.id}`, ala.token, { ttlDays: 5 })).body.channel.ttlDays).toBe(5);
    expect((await api('PATCH', `/channels/${c.id}`, bob.token, { ttlDays: 9 })).status).toBe(403);
    const def = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token)).body.channels.find((x) => x.isDefault)!;
    expect((await api('PATCH', `/channels/${def.id}`, ala.token, { ttlDays: 7 })).status).toBe(400);
  });

  it('the sweeper archives expired channels: read-only, searchable, with a notice; owner/admin restores', async () => {
    const c = await newChannel('sprint-tymczasowy', { ttlDays: 1 });
    await post(ala.token, c.id, 'unikalnefrazaarchiwum w kanale');
    const fresh = await newChannel('wciaz-aktywny', { ttlDays: 7 });

    const expired = t.bus.waitFor('chat.channel.expired', (p) => p.channelId === c.id);
    chat.now = () => new Date(Date.now() + 2 * 86_400_000);
    try {
      const archived = await chat.sweepExpiredChannels();
      expect(archived.map((x) => x.id)).toContain(c.id);
      expect(archived.map((x) => x.id)).not.toContain(fresh.id);
      // idempotent
      expect((await chat.sweepExpiredChannels()).map((x) => x.id)).not.toContain(c.id);
    } finally {
      chat.now = () => new Date();
    }
    await expired;

    const view = (await api<{ channel: ChannelSummary; canWrite: boolean; canManage: boolean }>('GET', `/channels/${c.id}`, bob.token)).body;
    expect(view.channel.archiveReason).toBe('ttl');
    expect(view.channel.archivedAt).not.toBeNull();
    expect(view.canWrite).toBe(false);
    expect((await api('POST', `/channels/${c.id}/messages`, bob.token, { body: 'za późno' })).status).toBe(403);
    expect((await api('POST', `/channels/${c.id}/extend`, ala.token)).status).toBe(400);

    const msgs = (await api<{ messages: Message[] }>('GET', `/channels/${c.id}/messages`, bob.token)).body.messages;
    const notice = msgs.at(-1)!;
    expect(notice.author.kind).toBe('system');
    expect(notice.body).toContain('automatycznie zarchiwizowany po 1 dniu bez aktywności');
    expect(notice.metadata).toMatchObject({ kind: 'channel_archived', reason: 'ttl' });

    const hits = (await api<{ results: { message: Message }[] }>('GET', '/search?q=unikalnefrazaarchiwum', bob.token)).body.results;
    expect(hits.some((h) => h.message.channelId === c.id)).toBe(true);

    // Bob is a plain member: cannot restore; Ala (owner) can — with a fresh countdown
    expect((await api('PATCH', `/channels/${c.id}`, bob.token, { archived: false })).status).toBe(403);
    const restored = await api<{ channel: ChannelSummary }>('PATCH', `/channels/${c.id}`, ala.token, { archived: false });
    expect(restored.body.channel).toMatchObject({ archivedAt: null, archiveReason: null, ttlDays: 1 });
    expect(new Date(restored.body.channel.expiresAt!).getTime()).toBeGreaterThan(Date.now() + 86_400_000 - 60_000);
    const last = (await api<{ messages: Message[] }>('GET', `/channels/${c.id}/messages`, ala.token)).body.messages.at(-1)!;
    expect(last.body).toBe('Ala Kowalska przywraca kanał z archiwum.');
  });
});

// ---------------------------------------------------------------------------------------------

describe('quiet notifications', () => {
  it('channels notify about mentions only by default; levels all / none', async () => {
    const c = await newChannel('ciche');
    expect(c.notificationLevel).toBe('mentions');
    notifications.length = 0;
    await post(ala.token, c.id, 'zwykła wiadomość');
    await settle();
    expect(notifsFor(bob.id)).toEqual([]);

    const set = await api<{ channel: ChannelSummary }>('PUT', `/channels/${c.id}/notifications`, bob.token, { level: 'all' });
    expect(set.body.channel).toMatchObject({ notificationLevel: 'all', notificationLevelExplicit: true });
    await post(ala.token, c.id, 'druga wiadomość');
    await settle();
    expect(notifsFor(bob.id).map((n) => n.title)).toEqual(['Ala Kowalska pisze na #ciche']);
    expect(notifsFor(cid.id)).toEqual([]);

    await api('PUT', `/channels/${c.id}/notifications`, bob.token, { level: 'none' });
    notifications.length = 0;
    await post(ala.token, c.id, `hej ${mentionMarkup('user', bob.id, 'Bob')}`);
    await settle();
    expect(notifsFor(bob.id)).toEqual([]);
    // back to the default
    expect((await api<{ channel: ChannelSummary }>('PUT', `/channels/${c.id}/notifications`, bob.token, { level: null })).body.channel).toMatchObject({
      notificationLevel: 'mentions',
      notificationLevelExplicit: false,
    });
    // non-members cannot set a level
    const other = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'bez-boba' })).body.channel;
    expect((await api('PUT', `/channels/${other.id}/notifications`, bob.token, { level: 'all' })).status).toBe(400);
  });

  it('DMs notify about everything by default', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'user', id: bob.id }] })).body.channel;
    expect(dm.notificationLevel).toBe('all');
    notifications.length = 0;
    await post(ala.token, dm.id, 'cześć');
    await settle();
    expect(notifsFor(bob.id).map((n) => n.kind)).toEqual(['dm']);
  });

  it('auto-follows threads (starter, repliers, mentioned) and respects mute', async () => {
    const c = await newChannel('watki-v3');
    const root = await post(ala.token, c.id, 'Pytanie do zespołu');
    notifications.length = 0;
    await post(bob.token, c.id, 'odpowiedź Boba', { threadId: root.id });
    await settle();
    // Ala started the thread → follows → notified
    expect(notifsFor(ala.id).map((n) => n.kind)).toEqual(['thread']);
    expect(notifsFor(ala.id)[0]!.title).toBe('Bob Nowak odpowiada w wątku w #watki-v3');
    expect(notifsFor(cid.id)).toEqual([]);
    const sub = await api<{ state: string; explicit: boolean }>('GET', `/messages/${root.id}/subscription`, bob.token);
    expect(sub.body).toMatchObject({ state: 'following', explicit: false });
    expect((await api<{ subscription: { state: string } }>('GET', `/messages/${root.id}/thread`, bob.token)).body.subscription).toMatchObject({ state: 'following' });

    notifications.length = 0;
    await post(cid.token, c.id, 'Cyprian też', { threadId: root.id });
    await settle();
    expect(notifsFor(ala.id).map((n) => n.kind)).toEqual(['thread']);
    expect(notifsFor(bob.id).map((n) => n.kind)).toEqual(['thread']);

    // Bob mutes: replies stop, mentions still notify
    expect((await api('PUT', `/messages/${root.id}/subscription`, bob.token, { state: 'muted' })).status).toBe(200);
    notifications.length = 0;
    await post(cid.token, c.id, 'kolejna', { threadId: root.id });
    await settle();
    expect(notifsFor(bob.id)).toEqual([]);
    await post(cid.token, c.id, `${mentionMarkup('user', bob.id, 'Bob')} spójrz`, { threadId: root.id });
    await settle();
    expect(notifsFor(bob.id).map((n) => n.kind)).toEqual(['mention']);
    // posting does not override an explicit choice
    await post(bob.token, c.id, 'piszę mimo wyciszenia', { threadId: root.id });
    expect((await api<{ state: string; explicit: boolean }>('GET', `/messages/${root.id}/subscription`, bob.token)).body).toMatchObject({ state: 'muted', explicit: true });

    // explicit follow of a thread you never posted in (any message of the thread addresses it)
    const reply = (await api<{ replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token)).body.replies[0]!;
    const followed = t.bus.waitFor('chat.thread.subscription.changed', (p) => p.subscription.userId === ala.id && p.subscription.state === 'none');
    await api('PUT', `/messages/${reply.id}/subscription`, ala.token, { state: 'none' });
    await followed;
    notifications.length = 0;
    await post(cid.token, c.id, 'już bez Ali', { threadId: root.id });
    await settle();
    expect(notifsFor(ala.id)).toEqual([]);
  });

  it('„Wyślij też na kanał”: the reply shows in the channel and counts as unread', async () => {
    const c = await newChannel('takze-na-kanal');
    const root = await post(ala.token, c.id, 'Root');
    await api('POST', `/channels/${c.id}/read`, bob.token, {});
    const reply = await post(ala.token, c.id, 'Ważna odpowiedź', { threadId: root.id, alsoSendToChannel: true });
    expect(reply).toMatchObject({ threadId: root.id, alsoSentToChannel: true });
    const quiet = await post(ala.token, c.id, 'zwykła odpowiedź', { threadId: root.id });
    expect(quiet.alsoSentToChannel).toBeUndefined();
    const list = (await api<{ messages: Message[] }>('GET', `/channels/${c.id}/messages`, bob.token)).body.messages;
    expect(list.map((m) => m.body)).toEqual(['Root', 'Ważna odpowiedź']);
    const summary = (await api<{ channel: ChannelSummary }>('GET', `/channels/${c.id}`, bob.token)).body.channel;
    expect(summary.unread).toBe(1);
    // thread followers hear about an also-sent reply too (channel default = mentions)
    expect((await api('PUT', `/messages/${root.id}/subscription`, bob.token, { state: 'following' })).status).toBe(200);
    notifications.length = 0;
    await post(ala.token, c.id, 'Druga ważna', { threadId: root.id, alsoSendToChannel: true });
    await settle();
    expect(notifsFor(bob.id).map((n) => n.kind)).toEqual(['thread']);
    // …but not when they muted the thread
    expect((await api('PUT', `/messages/${root.id}/subscription`, bob.token, { state: 'muted' })).status).toBe(200);
    notifications.length = 0;
    await post(ala.token, c.id, 'Trzecia', { threadId: root.id, alsoSendToChannel: true });
    await settle();
    expect(notifsFor(bob.id)).toEqual([]);
    // ignored outside threads
    const top = await post(ala.token, c.id, 'na kanale', { alsoSendToChannel: true });
    expect(top.alsoSentToChannel).toBeUndefined();
  });

  it('workflow / automation messages tagging their owner are not mentions', async () => {
    const c = await newChannel('automaty');
    await api('POST', `/channels/${c.id}/read`, ala.token, {});
    notifications.length = 0;
    const auto = await chat.postMessage({
      channelId: c.id,
      author: { kind: 'system' },
      body: `Przebieg uruchomiony przez ${mentionMarkup('user', ala.id, 'Ala')} — ${mentionMarkup('user', bob.id, 'Bob')} zatwierdź`,
      orgId,
      onBehalfOf: ala.id,
      metadata: { workflowRunId: crypto.randomUUID() },
    });
    expect(auto.mentions).toEqual([
      { kind: 'user', id: ala.id, auto: true },
      { kind: 'user', id: bob.id },
    ]);
    await settle();
    expect(notifsFor(ala.id)).toEqual([]);
    expect(notifsFor(bob.id).map((n) => n.kind)).toEqual(['mention']);
    expect((await api<{ channel: ChannelSummary }>('GET', `/channels/${c.id}`, ala.token)).body.channel.mentions).toBe(0);

    // the same text from a person is a real mention
    notifications.length = 0;
    await post(cid.token, c.id, `${mentionMarkup('user', ala.id, 'Ala')} zobacz`);
    await settle();
    expect(notifsFor(ala.id).map((n) => n.kind)).toEqual(['mention']);
  });

  it('marks notifications activeElsewhere when the person was active on a client in the last 2 minutes', async () => {
    const c = await newChannel('aktywnosc');
    notifications.length = 0;
    await post(ala.token, c.id, `${mentionMarkup('user', cid.id, 'Cyprian')} pierwsza`);
    await settle();
    expect(notifsFor(cid.id)[0]).toMatchObject({ activeElsewhere: false, activeClientIds: [] });

    expect((await api('POST', '/activity', cid.token, { clientId: 'desktop-tab-1234' })).status).toBe(204);
    expect((await api('POST', '/activity', cid.token, { clientId: 'x' })).status).toBe(400);
    notifications.length = 0;
    await post(ala.token, c.id, `${mentionMarkup('user', cid.id, 'Cyprian')} druga`);
    await settle();
    expect(notifsFor(cid.id)[0]).toMatchObject({ activeElsewhere: true, activeClientIds: ['desktop-tab-1234'] });

    // the window is 2 minutes
    expect(chat.activity.activeClients(cid.id, Date.now() + 121_000)).toEqual([]);
  });
});
