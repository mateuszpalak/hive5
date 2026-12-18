import { describe, expect, it } from 'vitest';
import { dashboardDataSchema, inboxResponseSchema, remindersWidgetResponseSchema } from './dashboard.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-10T10:00:00.000Z';

const counters = {
  errors: null,
  tasks: { columns: [{ key: 'todo', label: 'To do' }], mine: { todo: 1 }, team: { todo: 3 } },
  reviews: null,
  workflows: { running: 1, blocked: 0, failed: 0 },
  agents: { working: 1, blocked: 0, items: [{ id: ID, name: 'Ala', status: 'working', runId: ID }] },
  automations: null,
  devices: { online: 1, total: 2 },
};

describe('dashboard response schemas', () => {
  it('reads the dashboard as the server sends it', () => {
    const data = {
      decisions: [{ key: 'k1', kind: 'tool_approval', title: 'Run npm test?', link: '/agents/runs/r1', createdAt: AT, ref: { approvalId: ID } }],
      counters,
      activity: [{ key: 'a1', kind: 'agent_finished', title: 'Done', link: '/x', at: AT, status: 'succeeded' }],
      limits: null,
      teamLimits: null,
      unavailable: [],
      generatedAt: AT,
    };
    expect(dashboardDataSchema.parse(data)).toEqual(data);
  });

  it('drops decisions and activity of a kind the client does not know, and a broken counter reads as unavailable', () => {
    const parsed = dashboardDataSchema.parse({
      decisions: [{ key: 'k1', kind: 'future_kind', title: 't', link: '/', createdAt: AT, ref: {} }],
      counters: { ...counters, tasks: { columns: 'broken' } },
      activity: [{ key: 'a1', kind: 'future', title: 't', link: '/', at: AT }],
      limits: null,
      teamLimits: null,
      unavailable: ['tasks'],
      generatedAt: AT,
    });
    expect(parsed.decisions).toEqual([]);
    expect(parsed.activity).toEqual([]);
    expect(parsed.counters.tasks).toBeNull();
  });

  it('inbox items keep only the tags and counts the client knows', () => {
    const item = {
      id: 'i1',
      conversationId: 'channel:c1',
      kind: 'reminder',
      tags: ['reminders', 'mentions', 'future'],
      title: 'Ala',
      preview: 'hi',
      link: '/chat/c1',
      at: AT,
      unread: true,
      needsAction: false,
      projectId: null,
      reply: { kind: 'message', channelId: ID, threadId: null },
    };
    const parsed = inboxResponseSchema.parse({
      items: [item, { ...item, id: 'i2', kind: 'future' }, { ...item, id: 'i3', kind: 'mention' }],
      counts: { all: 1, future: 9 },
      nextBefore: null,
      unavailable: [],
    });
    expect(parsed.items.map((i) => i.id)).toEqual(['i1']);
    expect(parsed.items[0]!.tags).toEqual(['reminders']);
    expect(parsed.counts).toEqual({ all: 1 });
  });

  it('reminders with a note or a message target', () => {
    const reminder = {
      id: ID,
      orgId: ID,
      userId: ID,
      target: { kind: 'note' },
      note: 'call',
      remindAt: AT,
      status: 'pending',
      snoozeCount: 0,
      firedAt: null,
      completedAt: null,
      createdAt: AT,
      updatedAt: AT,
    };
    const parsed = remindersWidgetResponseSchema.parse({ due: [reminder], upcoming: [{ ...reminder, status: 'later' }], source: 'service' });
    expect(parsed.upcoming[0]!.status).toBe('pending');
  });
});
