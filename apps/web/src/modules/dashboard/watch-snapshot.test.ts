import { describe, expect, it } from 'vitest';
import type { DashboardData, InboxItem } from '@hive/contracts';
import { watchSnapshotSchema } from '@/platform/watch';
import { buildWatchSnapshot } from './watch-snapshot';

const now = new Date('2026-12-20T10:00:00.000Z');

function decision(key: string, kind: string, createdAt: string, link = `/workflows/runs/${key}`) {
  return { key, kind, title: `Item ${key}`, link, createdAt, ref: {} };
}

function dashboard(decisions: ReturnType<typeof decision>[], agents: { id: string; name: string; status: 'working' | 'blocked'; runId: string | null }[] = []): DashboardData {
  return { decisions, counters: { agents: { working: 0, blocked: 0, items: agents } } } as unknown as DashboardData;
}

function inboxItem(id: string, link: string): InboxItem {
  return {
    id,
    conversationId: 'c',
    kind: 'mention',
    tags: [],
    title: `Note ${id}`,
    preview: 'secret body',
    link,
    at: now.toISOString(),
    unread: true,
    needsAction: false,
    projectId: null,
    from: { kind: 'user', name: 'Ana' },
    reply: null,
  } as unknown as InboxItem;
}

describe('buildWatchSnapshot', () => {
  it('keeps only waiting items, oldest first, and drops messages', () => {
    const data = dashboard([decision('b', 'tool_approval', '2026-12-20T09:00:00Z'), decision('m', 'mention', '2026-12-19T09:00:00Z'), decision('a', 'workflow_gate', '2026-12-18T09:00:00Z')]);
    const snap = buildWatchSnapshot(data, [], 0, now);
    expect(snap.waiting.map((w) => w.key)).toEqual(['a', 'b']);
    expect(watchSnapshotSchema.parse(snap)).toEqual(snap);
  });

  it('links agents to their run when one is active, otherwise to the agent', () => {
    const snap = buildWatchSnapshot(
      dashboard(
        [],
        [
          { id: 'x', name: 'Bee', status: 'working', runId: 'r1' },
          { id: 'y', name: 'Wasp', status: 'blocked', runId: null },
        ],
      ),
      [],
      0,
      now,
    );
    expect(snap.agents.map((a) => a.path)).toEqual(['/agents/runs/r1', '/agents/y']);
  });

  it('sends notification titles without their message body and keeps links inside the app', () => {
    const snap = buildWatchSnapshot(dashboard([]), [inboxItem('1', '/chat/c/1'), inboxItem('2', 'https://evil.example/x')], 3, now);
    expect(JSON.stringify(snap)).not.toContain('secret body');
    expect(snap.notifications.map((n) => n.path)).toEqual(['/chat/c/1', '/dashboard']);
    expect(snap.unread).toBe(3);
  });

  it('caps lists and text so the snapshot fits the watch', () => {
    const many = Array.from({ length: 50 }, (_, i) => decision(`k${String(i).padStart(2, '0')}`, 'human_task', `2026-12-20T09:${String(i).padStart(2, '0')}:00Z`));
    many[0]!.title = 'x'.repeat(500);
    const snap = buildWatchSnapshot(dashboard(many), [], 0, now);
    expect(snap.waiting).toHaveLength(20);
    expect(snap.waiting[0]!.title.length).toBeLessThanOrEqual(120);
    expect(() => watchSnapshotSchema.parse(snap)).not.toThrow();
  });
});
