import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: {} }));

import { chatKeys } from './api';
import { applyMessage, removeMessage, type MessagesData } from './cache';
import { formatRemindAt, fromLocalInput, presetLabel, relativeTime, toLocalInput } from './reminders/time';
import { previewOf } from './reminders/preview';
import { afterDaysLabel, bumpActivity, clampTtl, daysLabel, ttlCountdown } from './ttl';
import type { ChatMessage, ThreadData } from './types';

function msg(id: string, at: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    channelId: 'c',
    threadId: null,
    author: { kind: 'user', id: 'u' },
    body: id,
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: at,
    ...extra,
  };
}

describe('reminder time helpers', () => {
  const now = new Date(2026, 10, 26, 10, 0); // Thu 26 Nov 2026, 10:00 local

  it('formats the reminder time relative to today', () => {
    expect(formatRemindAt(new Date(2026, 10, 26, 14, 30).toISOString(), now)).toBe('dziś 14:30');
    expect(formatRemindAt(new Date(2026, 10, 27, 9, 0).toISOString(), now)).toBe('jutro 9:00');
    expect(formatRemindAt(new Date(2026, 10, 25, 8, 5).toISOString(), now)).toBe('wczoraj 8:05');
    expect(formatRemindAt(new Date(2026, 10, 30, 9, 0).toISOString(), now)).toMatch(/30 lis.* 9:00$/);
    expect(formatRemindAt(new Date(2027, 0, 15, 9, 0).toISOString(), now)).toMatch(/2027.* 9:00$/);
  });

  it('round-trips datetime-local values and rejects garbage', () => {
    const d = new Date(2026, 11, 3, 7, 45);
    expect(toLocalInput(d)).toBe('2026-12-03T07:45');
    expect(fromLocalInput('2026-12-03T07:45')).toBe(d.toISOString());
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('jutro')).toBeNull();
  });

  it('describes relative times in Polish', () => {
    expect(relativeTime(new Date(now.getTime() + 20_000).toISOString(), now)).toBe('teraz');
    expect(relativeTime(new Date(now.getTime() + 5 * 60_000).toISOString(), now)).toBe('za 5 min');
    expect(relativeTime(new Date(now.getTime() + 3 * 3_600_000).toISOString(), now)).toBe('za 3 godz.');
    expect(relativeTime(new Date(now.getTime() + 3 * 86_400_000).toISOString(), now)).toBe('za 3 dni');
    expect(relativeTime(new Date(now.getTime() - 10 * 60_000).toISOString(), now)).toBe('10 min temu');
  });

  it('labels presets with the resolved local time', () => {
    expect(presetLabel('20m', now)).toEqual({ label: 'Za 20 minut', hint: '10:20' });
    expect(presetLabel('tomorrow', now).label).toBe('Jutro o 9:00');
    expect(presetLabel('next_week', now).hint).toMatch(/30 lis/);
  });

  it('previews message bodies without markup', () => {
    expect(previewOf('**Hej** @[Ala Kowalska](user:11111111-1111-4111-8111-111111111111) `kod`')).toBe('Hej @Ala Kowalska kod');
  });
});

describe('temporary channel countdown', () => {
  const now = new Date('2026-11-26T10:00:00Z');
  const base = { archivedAt: null, ttlDays: 7 };
  it('shows days, hours and minutes left', () => {
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-29T10:00:00Z' }, now)).toEqual({ label: 'Archiwizacja za 3 dni', urgent: false });
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-27T11:00:00Z' }, now)).toEqual({ label: 'Archiwizacja za 2 dni', urgent: false });
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-27T10:00:00Z' }, now)).toEqual({ label: 'Archiwizacja za 1 dzień', urgent: false });
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-26T15:00:00Z' }, now)).toEqual({ label: 'Archiwizacja za 5 godz.', urgent: true });
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-26T10:20:00Z' }, now)).toEqual({ label: 'Archiwizacja za 20 min', urgent: true });
    expect(ttlCountdown({ ...base, expiresAt: '2026-11-26T09:00:00Z' }, now)?.label).toBe('Archiwizacja za chwilę');
    expect(ttlCountdown({ archivedAt: null, ttlDays: null, expiresAt: null }, now)).toBeNull();
    expect(ttlCountdown({ ...base, archivedAt: '2026-11-25T00:00:00Z', expiresAt: '2026-11-29T10:00:00Z' }, now)).toBeNull();
  });

  it('restarts the countdown on activity', () => {
    const c = { ttlDays: 2, archivedAt: null, lastActivityAt: '2026-11-25T10:00:00.000Z', expiresAt: '2026-11-27T10:00:00.000Z' };
    expect(bumpActivity(c, '2026-11-26T10:00:00.000Z')).toMatchObject({ lastActivityAt: '2026-11-26T10:00:00.000Z', expiresAt: '2026-11-28T10:00:00.000Z' });
    // older events don't move it back; permanent channels are untouched
    expect(bumpActivity(c, '2026-11-24T10:00:00.000Z')).toBe(c);
    const perm = { ttlDays: null, archivedAt: null, lastActivityAt: null, expiresAt: null };
    expect(bumpActivity(perm, '2026-11-26T10:00:00.000Z')).toBe(perm);
  });

  it('uses correct Polish forms', () => {
    expect(daysLabel(1)).toBe('1 dzień');
    expect(daysLabel(7)).toBe('7 dni');
    expect(afterDaysLabel(1)).toBe('po 1 dniu');
    expect(afterDaysLabel(14)).toBe('po 14 dniach');
    expect(clampTtl(0)).toBe(1);
    expect(clampTtl(9999)).toBe(365);
  });
});

describe('„Wyślij też na kanał” in the caches', () => {
  it('puts the reply into the thread and the channel timeline, and removes it from both', () => {
    const qc = new QueryClient();
    const root = msg('root', '2026-01-01T00:00:01Z', { replyCount: 1 });
    qc.setQueryData<MessagesData>(chatKeys.messages('c'), { pages: [{ messages: [root], hasMore: false }], pageParams: [undefined] });
    qc.setQueryData<ThreadData>(chatKeys.thread('root'), { root, replies: [] });

    applyMessage(qc, msg('r1', '2026-01-01T00:00:02Z', { threadId: 'root', alsoSentToChannel: true }));
    applyMessage(qc, msg('r2', '2026-01-01T00:00:03Z', { threadId: 'root' }));
    expect(qc.getQueryData<MessagesData>(chatKeys.messages('c'))!.pages[0]!.messages.map((m) => m.id)).toEqual(['root', 'r1']);
    expect(qc.getQueryData<ThreadData>(chatKeys.thread('root'))!.replies.map((m) => m.id)).toEqual(['r1', 'r2']);

    removeMessage(qc, 'c', 'r1', 'root');
    expect(qc.getQueryData<MessagesData>(chatKeys.messages('c'))!.pages[0]!.messages.map((m) => m.id)).toEqual(['root']);
    expect(qc.getQueryData<ThreadData>(chatKeys.thread('root'))!.replies.map((m) => m.id)).toEqual(['r2']);
  });
});
