import { describe, expect, it } from 'vitest';
import type { DashboardDecision, InboxItem, Reminder } from '@hive/contracts';
import { applyState, buildResponse, collapseItems, countBadge, countUnread, decisionToItem, reminderToItem, type InboxItemState } from './inbox.ts';
import { plainText } from './inbox-sources.ts';
import { buildUsageResponse, lastDays, localMidnight, type UsageBucket } from './usage.ts';

const CH = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const TH = '33333333-3333-4333-8333-333333333333';

const item = (id: string, at: string, extra: Partial<InboxItem> = {}): InboxItem => ({
  id,
  conversationId: id,
  kind: 'thread_reply',
  tags: ['threads'],
  title: id,
  preview: '',
  link: '/',
  at,
  unread: true,
  needsAction: false,
  projectId: null,
  reply: { kind: 'none' },
  ...extra,
});

const decision = (extra: Partial<DashboardDecision>): DashboardDecision => ({
  key: 'k',
  kind: 'mention',
  title: 'T',
  link: '/l',
  createdAt: '2026-11-26T10:00:00.000Z',
  ref: {},
  ...extra,
});

describe('decisionToItem', () => {
  it('shows mention markup as @name in mention and decision previews', () => {
    const m = decisionToItem(decision({ detail: `@[Ala Smoke](user:${CH}) can you look at the v3 review?`, ref: { channelId: CH, messageId: MSG } }));
    expect(m.preview).toBe('@Ala Smoke can you look at the v3 review?');
    const g = decisionToItem(decision({ kind: 'workflow_gate', detail: `Approves @[Bob](agent:${CH})\nline 2`, ref: { runId: 'r', nodeId: 'n' } }));
    expect(g.preview).toBe('Approves @Bob\nline 2');
  });

  it('turns a channel mention into its thread conversation', () => {
    const i = decisionToItem(
      decision({
        kind: 'mention',
        ref: { channelId: CH, messageId: MSG },
        from: 'Bartek',
        detail: 'hey',
      }),
    );
    expect(i).toMatchObject({
      id: `thread:${CH}:${MSG}`,
      kind: 'mention',
      tags: ['mentions', 'threads'],
      reply: { kind: 'message', channelId: CH, threadId: MSG },
      needsAction: false,
      preview: 'hey',
    });
    expect(i.from).toEqual({ kind: 'user', name: 'Bartek' });
  });

  it('keeps a mention inside a thread in that thread, and a DM in its channel', () => {
    expect(decisionToItem(decision({ ref: { channelId: CH, messageId: MSG, threadId: TH } })).conversationId).toBe(`thread:${CH}:${TH}`);
    const dm = decisionToItem(decision({ kind: 'dm', ref: { channelId: CH, messageId: MSG } }));
    expect(dm).toMatchObject({
      id: `channel:${CH}`,
      kind: 'dm',
      tags: ['mentions'],
      reply: { kind: 'message', channelId: CH, threadId: null },
    });
    // a mention in a DM channel is also answered in the channel
    expect(decisionToItem(decision({ ref: { channelId: CH, messageId: MSG } }), new Set([CH])).conversationId).toBe(`channel:${CH}`);
  });

  it('maps decisions to stable conversations that need action', () => {
    const gate = decisionToItem(decision({ kind: 'workflow_gate', ref: { runId: 'r1', nodeId: 'gate' } }));
    expect(gate).toMatchObject({
      id: 'workflow:r1:gate',
      kind: 'decision',
      needsAction: true,
      tags: ['needs_action'],
      reply: {
        kind: 'decision',
        ref: { runId: 'r1', nodeId: 'gate', decisionKind: 'workflow_gate' },
      },
    });
    expect(
      decisionToItem(
        decision({
          kind: 'tool_approval',
          ref: { approvalId: 'a1' },
          from: 'Pomocnik',
        }),
      ),
    ).toMatchObject({
      id: 'approval:a1',
      tags: ['needs_action', 'agent_activity'],
      from: { kind: 'agent', name: 'Pomocnik' },
    });
    expect(decisionToItem(decision({ kind: 'handoff', ref: { handoffId: 'h1' } })).id).toBe('handoff:h1');
    expect(
      decisionToItem(
        decision({
          kind: 'human_task',
          ref: { runId: 'r', nodeId: 'n', taskId: 't' },
        }),
      ).id,
    ).toBe('workflow:r:n');
    expect(decisionToItem(decision({ kind: 'workflow_review', key: 'x:1', ref: {} })).id).toBe('decision:x:1');
  });
});

describe('reminderToItem', () => {
  const base: Reminder = {
    id: 'rem-1',
    orgId: 'o',
    userId: 'u',
    target: { kind: 'note' },
    note: 'Call the customer\ndetails',
    remindAt: '2026-11-26T09:00:00.000Z',
    status: 'fired',
    snoozeCount: 0,
    firedAt: '2026-11-26T09:00:01.000Z',
    completedAt: null,
    createdAt: '2026-11-25T09:00:00.000Z',
    updatedAt: '2026-11-26T09:00:01.000Z',
  };
  it('notes have no reply target; messages are answered in the thread', () => {
    expect(reminderToItem(base)).toMatchObject({
      id: 'reminder:rem-1',
      kind: 'reminder',
      title: 'Call the customer',
      reply: { kind: 'none' },
      at: base.firedAt,
      tags: ['reminders'],
    });
    const msg = reminderToItem(
      {
        ...base,
        note: '',
        target: {
          kind: 'message',
          channelId: CH,
          messageId: MSG,
          threadId: null,
        },
        preview: {
          channelName: '#general',
          authorName: 'Ala',
          excerpt: 'content',
          link: '/chat/x',
        },
      },
      'p1',
    );
    expect(msg).toMatchObject({
      title: 'Reminder: message from Ala (#general)',
      preview: 'content',
      link: '/chat/x',
      projectId: 'p1',
      reply: { kind: 'message', channelId: CH, threadId: MSG },
    });
  });
});

describe('collapse, state, response', () => {
  it('collapses one conversation into one item (strongest kind, newest activity)', () => {
    const list = collapseItems([
      [item('a', '2026-11-26T10:00:00.000Z', { preview: 'stare' })],
      [
        item('a', '2026-11-26T11:00:00.000Z', {
          kind: 'mention',
          tags: ['mentions'],
          preview: 'new',
          unread: false,
        }),
        item('b', '2026-11-26T12:00:00.000Z'),
      ],
    ]);
    expect(list.map((i) => i.id)).toEqual(['b', 'a']);
    expect(list[1]).toMatchObject({
      kind: 'mention',
      at: '2026-11-26T11:00:00.000Z',
      preview: 'new',
      unread: true,
    });
    expect(list[1]!.tags.sort()).toEqual(['mentions', 'threads']);
  });

  it('applies read / done / snooze, resurfacing on newer activity', () => {
    const now = new Date('2026-11-26T12:00:00.000Z');
    const st = (s: Partial<InboxItemState>): InboxItemState => ({
      itemId: 'x',
      readAt: null,
      doneAt: null,
      snoozedUntil: null,
      ...s,
    });
    const items = [
      item('read', '2026-11-26T10:00:00.000Z'),
      item('readOld', '2026-11-26T11:00:00.000Z'),
      item('done', '2026-11-26T10:00:00.000Z'),
      item('doneOld', '2026-11-26T11:00:00.000Z'),
      item('snoozed', '2026-11-26T10:00:00.000Z'),
      item('woke', '2026-11-26T10:00:00.000Z'),
      item('draft', '2026-11-26T10:00:00.000Z', {
        kind: 'draft',
        unread: true,
      }),
    ];
    const states = new Map<string, InboxItemState>([
      ['read', st({ readAt: '2026-11-26T10:30:00.000Z' })],
      ['readOld', st({ readAt: '2026-11-26T10:30:00.000Z' })],
      ['done', st({ doneAt: '2026-11-26T10:30:00.000Z' })],
      ['doneOld', st({ doneAt: '2026-11-26T10:30:00.000Z' })],
      ['snoozed', st({ snoozedUntil: '2026-11-26T13:00:00.000Z' })],
      [
        'woke',
        st({
          readAt: '2026-11-26T10:30:00.000Z',
          snoozedUntil: '2026-11-26T11:30:00.000Z',
        }),
      ],
    ]);
    const out = new Map(applyState(items, states, now).map((i) => [i.id, i.unread]));
    expect([...out.keys()].sort()).toEqual(['doneOld', 'draft', 'read', 'readOld', 'woke']);
    expect(out.get('read')).toBe(false);
    expect(out.get('readOld')).toBe(true);
    expect(out.get('doneOld')).toBe(true);
    expect(out.get('woke')).toBe(true);
    expect(out.get('draft')).toBe(false);
  });

  it('filters, counts and pages', () => {
    const items = [
      item('m', '2026-11-26T12:00:00.000Z', {
        kind: 'mention',
        tags: ['mentions', 'threads'],
        projectId: 'p1',
      }),
      item('d', '2026-11-26T11:00:00.000Z', {
        kind: 'decision',
        tags: ['needs_action'],
        needsAction: true,
        unread: false,
      }),
      item('t', '2026-11-26T10:00:00.000Z', { projectId: 'p2' }),
    ];
    expect(countUnread(items, null)).toEqual({
      all: 2,
      mentions: 1,
      threads: 2,
      needs_action: 1,
      agent_activity: 0,
      agent_decisions: 0,
      reminders: 0,
      drafts: 0,
    });
    expect(countUnread(items, 'p1')).toMatchObject({
      all: 1,
      project: 1,
      needs_action: 1,
    });
    const page1 = buildResponse(items, {
      filter: 'all',
      projectId: null,
      limit: 2,
      unavailable: [],
    });
    expect(page1.items.map((i) => i.id)).toEqual(['m', 'd']);
    expect(page1.nextBefore).toBe('2026-11-26T11:00:00.000Z');
    const page2 = buildResponse(items, {
      filter: 'all',
      projectId: null,
      limit: 2,
      before: page1.nextBefore,
      unavailable: ['x'],
    });
    expect(page2).toMatchObject({ nextBefore: null, unavailable: ['x'] });
    expect(page2.items.map((i) => i.id)).toEqual(['t']);
    expect(
      buildResponse(items, {
        filter: 'project',
        projectId: 'p2',
        limit: 10,
        unavailable: [],
      }).items.map((i) => i.id),
    ).toEqual(['t']);
    expect(
      buildResponse(items, {
        filter: 'threads',
        projectId: null,
        limit: 10,
        unavailable: [],
      }).items.map((i) => i.id),
    ).toEqual(['m', 't']);
  });

  it('the Inbox tab counter: unread or needs action, each item once, in the project scope', () => {
    const items = [
      item('m', '2026-11-26T12:00:00.000Z', { kind: 'mention', projectId: 'p1' }),
      // opened but still waiting: stays counted
      item('d', '2026-11-26T11:00:00.000Z', { kind: 'decision', needsAction: true, unread: false }),
      // unread and waiting: counted once
      item('g', '2026-11-26T10:30:00.000Z', { kind: 'decision', needsAction: true, unread: true, projectId: 'p2' }),
      // read conversation: not counted
      item('t', '2026-11-26T10:00:00.000Z', { unread: false }),
    ];
    expect(countBadge(items, null)).toEqual({ count: 3, unread: 2, needsAction: 2 });
    expect(countBadge(items, 'p1')).toEqual({ count: 2, unread: 1, needsAction: 1 });
    expect(countBadge([], null)).toEqual({ count: 0, unread: 0, needsAction: 0 });
  });

  it('renders mention markup as plain text', () => {
    expect(plainText(`Hi @[Ala Nowak](user:${CH}),\n  look`)).toBe('Hi @Ala Nowak, look');
    expect(plainText('x'.repeat(10), 5)).toBe('xxxx…');
  });
});

describe('usage buckets', () => {
  const now = new Date('2026-11-26T23:30:00.000Z');
  it('computes local days and midnights for a UTC offset', () => {
    // Warsaw in winter: getTimezoneOffset() = -60 → 23:30Z is already 27 Nov locally
    expect(lastDays(now, -60).at(-1)).toBe('2026-11-27');
    expect(lastDays(now, 0)).toHaveLength(7);
    expect(lastDays(now, 0)[0]).toBe('2026-11-20');
    expect(localMidnight(now, -60, 0).toISOString()).toBe('2026-11-26T23:00:00.000Z');
    expect(localMidnight(now, 0, 6).toISOString()).toBe('2026-11-20T00:00:00.000Z');
  });

  it('sums today and the week per agent, most expensive first', () => {
    const b = (agentId: string, day: string, cost: number, partial = false): UsageBucket => ({
      agentId,
      name: agentId.toUpperCase(),
      day,
      turns: 2,
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: cost,
      costPartial: partial,
    });
    const res = buildUsageResponse([b('a', '2026-11-26', 0.5), b('b', '2026-11-26', 1), b('a', '2026-11-22', 2, true), b('a', '2026-10-01', 99)], {
      now,
      tzOffsetMin: 0,
      scope: 'mine',
      source: 'runs',
    });
    expect(res.today.totals).toMatchObject({
      turns: 4,
      costUsd: 1.5,
      costPartial: false,
    });
    expect(res.today.perAgent.map((a) => a.agentId)).toEqual(['b', 'a']);
    expect(res.last7Days.totals).toMatchObject({
      turns: 6,
      costUsd: 3.5,
      costPartial: true,
      inputTokens: 300,
    });
    expect(res.last7Days.perAgent[0]).toMatchObject({
      agentId: 'a',
      totals: { costUsd: 2.5 },
    });
    expect(res.last7Days.perDay.map((d) => d.totals.costUsd)).toEqual([0, 0, 2, 0, 0, 0, 1.5]);
    expect(res.from).toBe('2026-11-20T00:00:00.000Z');
  });
});
