import { describe, expect, it, vi } from 'vitest';
import type { DashboardContributor, DashboardDecision, DashboardQuery, InboxQuery } from '@hive/contracts';
import { aggregate, aggregateDecisions } from './aggregate.ts';
import { decisionToItem } from './inbox.ts';
import { decisionsSource } from './inbox-sources.ts';

const query: DashboardQuery = { orgId: 'o', userId: 'u', role: 'member', projectId: null };
const inboxQuery: InboxQuery = { ...query, filter: 'all', before: null, limit: 500 };
const ignore = () => {};

const decision = (key: string, minute: number, extra: Partial<DashboardDecision> = {}): DashboardDecision => ({
  key,
  kind: 'workflow_gate',
  title: key,
  link: `/${key}`,
  createdAt: new Date(Date.UTC(2026, 10, 26, 10, minute)).toISOString(),
  ref: {},
  ...extra,
});

const failing = async () => Promise.reject(new Error('down'));

function contributors(): DashboardContributor[] {
  return [
    {
      id: 'gates',
      decisions: async () => [
        decision('shared', 5, { detail: 'Ask @[Bob](user:11111111-1111-4111-8111-111111111111)' }),
        decision('p1', 6, { projectId: 'p1' }),
        decision('p2', 7, { projectId: 'p2' }),
        ...Array.from({ length: 95 }, (_, i) => decision(`g${i}`, 100 + i)),
      ],
      overview: vi.fn(async () => ({ counters: { workflows: { running: 1, blocked: 0, failed: 0 } } })),
    },
    { id: 'chat', decisions: async () => Array.from({ length: 20 }, (_, i) => decision(`m${i}`, 90 + i * 5, { kind: i % 2 ? 'mention' : 'dm' })), overview: null },
    { id: 'repeats', decisions: async () => [decision('shared', 5, { title: 'second copy' })], overview: null },
    { id: 'broken', decisions: failing, overview: null },
    { id: 'counters', decisions: null, overview: vi.fn(async () => ({ activity: [] })) },
  ];
}

describe('decisions-only read', () => {
  it.each([null, 'p1'])('returns the decisions of the full read without reading the overview (project %s)', async (projectId) => {
    const list = contributors();
    const only = await aggregateDecisions(list, { ...query, projectId }, ignore);
    for (const c of list) if (c.overview) expect(c.overview).not.toHaveBeenCalled();
    const full = await aggregate(list, { ...query, projectId }, ignore);
    expect(only).toEqual(full.decisions);
    expect(only).toHaveLength(100);

    const items = await decisionsSource(() => list, ignore).collect({ ...inboxQuery, projectId });
    expect(items).toEqual(full.decisions.filter((d) => d.kind !== 'mention' && d.kind !== 'dm').map(decisionToItem));
  });

  it('throws only when every contributor that has decisions failed', async () => {
    const counters: DashboardContributor = { id: 'counters', decisions: null, overview: async () => ({}) };
    const broken = (id: string): DashboardContributor => ({ id, decisions: failing, overview: null });
    const empty: DashboardContributor = { id: 'empty', decisions: async () => [], overview: null };
    const failed: string[] = [];
    const read = (list: DashboardContributor[]) => aggregateDecisions(list, query, (id) => void failed.push(id));

    await expect(read([broken('a'), counters, broken('b')])).rejects.toThrow('dashboard contributors unavailable: a, b');
    expect(failed).toEqual(['a', 'b']);
    expect(await read([broken('a'), empty])).toEqual([]);
    expect(await read([counters])).toEqual([]);
    expect(await read([])).toEqual([]);
  });

  it('a contributor whose overview fails is unavailable in the full read and still gives its decisions to the Inbox', async () => {
    const half: DashboardContributor = { id: 'half', decisions: async () => [decision('d', 1)], overview: failing };
    expect(await aggregate([half], query, ignore)).toMatchObject({ decisions: [], unavailable: ['half'] });
    expect((await aggregateDecisions([half], query, ignore)).map((d) => d.key)).toEqual(['d']);
  });
});
