import { describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { agentsAnswerIn, badgeTotal, buildRows, firstUnreadId, groupByDay, channelTitle, dayLabel, groupMembers, makeLookup, replyLabel, snippetParts } from './format';
import type { ChannelSummary, ChatMessage } from './types';

const ME = 'me';
function msg(id: string, author: string, at: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    channelId: 'c',
    threadId: null,
    author: { kind: 'user', id: author },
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

function channel(partial: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: 'c',
    orgId: 'o',
    projectId: null,
    kind: 'public',
    name: 'ogólny',
    topic: '',
    createdBy: ME,
    createdAt: '2026-01-01T00:00:00Z',
    archivedAt: null,
    isDefault: false,
    isMember: true,
    myRole: 'member',
    lastReadAt: null,
    unread: 0,
    mentions: 0,
    lastMessageAt: null,
    memberCount: 2,
    ...partial,
  };
}

describe('buildRows', () => {
  it('adds day dividers, unread marker and compacts consecutive messages', () => {
    const list = [
      msg('a', 'x', '2026-11-25T10:00:00'),
      msg('b', 'x', '2026-11-25T10:02:00'),
      msg('c', 'x', '2026-11-25T10:30:00'),
      msg('d', 'y', '2026-11-26T09:00:00'),
      msg('e', 'y', '2026-11-26T09:01:00'),
    ];
    const rows = buildRows(list, { unreadFromId: firstUnreadId(list, ME, '2026-11-26T08:00:00'), now: new Date('2026-11-26T12:00:00') });
    expect(rows.map((r) => (r.type === 'message' ? `${r.message.id}${r.compact ? '*' : ''}` : r.type === 'day' ? r.label : 'NEW'))).toEqual(['Wczoraj', 'a', 'b*', 'c', 'Dzisiaj', 'NEW', 'd', 'e*']);
  });

  it('starts a new group for a thread reply also sent to the channel', () => {
    const list = [
      msg('root', 'x', '2026-11-26T10:00:00'),
      msg('r1', 'x', '2026-11-26T10:01:00', { threadId: 'root', alsoSentToChannel: true }),
      msg('r2', 'x', '2026-11-26T10:02:00', { threadId: 'root', alsoSentToChannel: true }),
      msg('next', 'x', '2026-11-26T10:03:00'),
    ];
    const rows = buildRows(list, { now: new Date('2026-11-26T12:00:00') });
    expect(rows.flatMap((r) => (r.type === 'message' ? [`${r.message.id}${r.compact ? '*' : ''}`] : []))).toEqual(['root', 'r1', 'r2*', 'next']);
  });

  it('starts a new group when the next agent reply is paid by someone else, so every payer stays visible (D9, PLQ-717)', () => {
    const agent = (id: string, at: string, payerId: string) => msg(id, 'bee', at, { author: { kind: 'agent', id: 'bee' }, metadata: { payerId } });
    const list = [agent('a1', '2026-11-26T10:00:00', 'me'), agent('a2', '2026-11-26T10:01:00', 'me'), agent('a3', '2026-11-26T10:02:00', 'ola')];
    const rows = buildRows(list, { now: new Date('2026-11-26T12:00:00') });
    expect(rows.flatMap((r) => (r.type === 'message' ? [`${r.message.id}${r.compact ? '*' : ''}`] : []))).toEqual(['a1', 'a2*', 'a3']);
  });

  it('groups rows by day so each day label sticks only inside its own day (PLQ-625)', () => {
    const list = [msg('a', 'x', '2026-11-25T10:00:00'), msg('b', 'x', '2026-11-26T09:00:00'), msg('c', 'y', '2026-11-26T09:30:00')];
    const days = groupByDay(buildRows(list, { unreadFromId: 'c', now: new Date('2026-11-26T12:00:00') }));
    expect(days.map((d) => [d.label, d.rows.map((r) => (r.type === 'message' ? r.message.id : 'NEW'))])).toEqual([
      ['Wczoraj', ['a']],
      ['Dzisiaj', ['b', 'NEW', 'c']],
    ]);
    expect(groupByDay([])).toEqual([]);
  });

  it('never marks my own messages as new', () => {
    expect(firstUnreadId([msg('a', ME, '2026-11-26T09:00:00')], ME, '2026-11-26T08:00:00')).toBeNull();
    expect(firstUnreadId([msg('a', 'x', '2026-11-26T09:00:00')], ME, null)).toBeNull();
  });
});

describe('helpers', () => {
  it('Polish plurals', () => {
    expect(replyLabel(1)).toBe('1 odpowiedź');
    expect(replyLabel(3)).toBe('3 odpowiedzi');
    expect(replyLabel(5)).toBe('5 odpowiedzi');
  });

  it('English plurals', () => {
    setLocalePreference('en');
    try {
      expect(replyLabel(1)).toBe('1 reply');
      expect(replyLabel(3)).toBe('3 replies');
    } finally {
      setLocalePreference('pl');
    }
  });

  it('day labels', () => {
    const now = new Date('2026-11-26T12:00:00');
    expect(dayLabel('2026-11-26T08:00:00', now)).toBe('Dzisiaj');
    expect(dayLabel('2026-11-25T08:00:00', now)).toBe('Wczoraj');
    expect(dayLabel('2026-11-20T08:00:00', now)).toMatch(/20 listopada/);
  });

  it('names DMs by the other participants', () => {
    const lookup = makeLookup({ users: [{ id: 'u1', name: 'Ala', email: '', avatarUrl: null }], agents: [{ id: 'a1', slug: 'r', name: 'Reviewer', avatar: null, role: '', status: 'idle' }] });
    const dm = channel({
      kind: 'group_dm',
      members: [
        { kind: 'user', id: ME },
        { kind: 'user', id: 'u1' },
        { kind: 'agent', id: 'a1' },
      ],
    });
    expect(channelTitle(dm, ME, lookup)).toBe('Ala, Reviewer');
    expect(channelTitle(channel({ name: 'dev' }), ME, lookup)).toBe('dev');
  });

  it('gives a group DM the faces of its other members, people and agents, without me (PLQ-628)', () => {
    const dir = {
      users: [
        { id: ME, name: 'Me', email: '', avatarUrl: 'https://lh3.test/me.jpg' },
        { id: 'u1', name: 'Ala', email: '', avatarUrl: 'https://lh3.test/ala.jpg' },
      ],
      agents: [{ id: 'a1', slug: 'code-reviewer', name: 'Reviewer', avatar: '🔍', role: '', status: 'idle' as const }],
    };
    const dm = channel({
      kind: 'group_dm',
      members: [
        { kind: 'user', id: 'u1' },
        { kind: 'user', id: ME },
        { kind: 'agent', id: 'a1' },
        { kind: 'user', id: 'gone' },
      ],
    });
    expect(groupMembers(dm, ME, dir)).toEqual([
      { id: 'u1', kind: 'user', name: 'Ala', src: 'https://lh3.test/ala.jpg' },
      { id: 'a1', kind: 'agent', name: 'Reviewer', src: '🔍', slug: 'code-reviewer' },
      { id: 'gone', kind: 'user', name: '?', src: null },
    ]);
    expect(channelTitle(dm, ME, makeLookup(dir))).toBe('Ala, Reviewer, Nieznany użytkownik');
  });

  it('badge counts mentions and direct unread', () => {
    expect(badgeTotal([channel({ unread: 5, mentions: 1 }), channel({ id: 'd', kind: 'dm', unread: 2 })])).toBe(3);
  });

  it('splits search snippets safely', () => {
    expect(snippetParts('a <mark>plan</mark> <b>x</b>')).toEqual([
      { text: 'a ', mark: false },
      { text: 'plan', mark: true },
      { text: ' <b>x</b>', mark: false },
    ]);
  });
});

describe('agentsAnswerIn (PLQ-627)', () => {
  const user = (id: string) => ({ kind: 'user' as const, id });
  const agent = (id: string) => ({ kind: 'agent' as const, id });
  it('a channel, a DM with an agent and a group DM with an agent get the agent controls; people only do not', () => {
    expect(agentsAnswerIn({ kind: 'public', members: [] })).toBe(true);
    expect(agentsAnswerIn({ kind: 'private' })).toBe(true);
    expect(agentsAnswerIn({ kind: 'dm', members: [user('me'), agent('a1')] })).toBe(true);
    expect(agentsAnswerIn({ kind: 'group_dm', members: [user('me'), user('bob'), agent('a1')] })).toBe(true);
    expect(agentsAnswerIn({ kind: 'dm', members: [user('me'), user('bob')] })).toBe(false);
    expect(agentsAnswerIn({ kind: 'group_dm', members: [user('me'), user('bob'), user('eve')] })).toBe(false);
    expect(agentsAnswerIn({ kind: 'dm' })).toBe(false);
  });
});
