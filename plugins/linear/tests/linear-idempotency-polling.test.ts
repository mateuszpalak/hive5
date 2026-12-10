import { describe, expect, it, vi } from 'vitest';
import type { AppContext, PluginHost } from '@hive/plugin-sdk';
import pluginModule from '../0.1.0/index.ts';
import { issueDedupeKey } from '../0.1.0/polling.ts';
import { linearSettingsSchema, type LinearSettings } from '../0.1.0/settings.ts';
import { stableUuid } from '../0.1.0/tools.ts';
import type { ReliableAppPlugin } from '../0.1.0/extensions.ts';

const settings: LinearSettings = linearSettingsSchema.parse({ apiKey: 'lin_api_test', team: 'ENG' });
const KEY = 'run-1:comment:1';

interface Gql {
  query: string;
  variables: Record<string, unknown>;
}

function ctxWith(handler: (req: Gql) => unknown): { ctx: AppContext<LinearSettings>; calls: Gql[] } {
  const calls: Gql[] = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as Gql;
    calls.push(req);
    return new Response(JSON.stringify(handler(req)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return {
    ctx: { orgId: 'org', settings, log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, fetch: fetchImpl, emit: vi.fn() },
    calls,
  };
}

const rawIssue = (over: Record<string, unknown> = {}) => ({
  id: 'iss-1',
  identifier: 'ENG-1',
  title: 'Błąd',
  url: 'https://linear.app/acme/issue/ENG-1',
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
  state: { id: 's', name: 'Todo', type: 'unstarted' },
  team: { id: 't', key: 'ENG', name: 'Eng' },
  labels: { nodes: [] },
  ...over,
});

async function plugin(): Promise<ReliableAppPlugin<LinearSettings>> {
  return (await pluginModule.create({ log: { debug: vi.fn() } } as unknown as PluginHost)) as unknown as ReliableAppPlugin<LinearSettings>;
}

describe('linear: idempotency and polling', () => {
  it('derives stable UUIDs from idempotency keys', () => {
    const a = stableUuid(KEY, 'comment');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(stableUuid(KEY, 'comment')).toBe(a);
    expect(stableUuid(KEY, 'issue')).not.toBe(a);
  });

  it('linear.comment creates the comment with a deterministic id and the check finds it', async () => {
    const p = await plugin();
    let exists = false;
    const { ctx, calls } = ctxWith((req) => {
      if (req.query.includes('HiveIssue(')) return { data: { issue: rawIssue() } };
      if (req.query.includes('HiveCommentCreate')) {
        exists = true;
        return { data: { commentCreate: { success: true, comment: { id: (req.variables['input'] as { id: string }).id, url: 'u' } } } };
      }
      if (req.query.includes('HiveComment(')) return exists ? { data: { comment: { id: req.variables['id'], url: 'u', issue: { identifier: 'ENG-1' } } } } : { data: { comment: null } };
      return { data: {} };
    });
    const check = p.actionChecks['linear.comment']!;
    await expect(check.check(ctx, { id: 'ENG-1', body: 'x' }, KEY)).resolves.toEqual({ status: 'not_found' });
    const action = p.actions!['linear.comment']!;
    await action.run(ctx, action.inputSchema.parse({ id: 'ENG-1', body: 'Gotowe', idempotencyKey: KEY }));
    const create = calls.find((c) => c.query.includes('HiveCommentCreate'))!;
    expect((create.variables['input'] as { id: string }).id).toBe(stableUuid(KEY, 'comment'));
    await expect(check.check(ctx, { id: 'ENG-1', body: 'x' }, KEY)).resolves.toMatchObject({ status: 'found', output: { commentId: stableUuid(KEY, 'comment') } });
  });

  it('a repeated create with the same id returns the existing comment', async () => {
    const p = await plugin();
    const { ctx } = ctxWith((req) => {
      if (req.query.includes('HiveIssue(')) return { data: { issue: rawIssue() } };
      if (req.query.includes('HiveCommentCreate')) return { errors: [{ message: 'Entity with this id already exists' }] };
      if (req.query.includes('HiveComment(')) return { data: { comment: { id: req.variables['id'], url: 'u', issue: { identifier: 'ENG-1' } } } };
      return { data: {} };
    });
    const action = p.actions!['linear.comment']!;
    await expect(action.run(ctx, action.inputSchema.parse({ id: 'ENG-1', body: 'Gotowe', idempotencyKey: KEY }))).resolves.toMatchObject({ commentId: stableUuid(KEY, 'comment') });
  });

  it('polls issues after a baseline and tags them with the webhook dedupe key', async () => {
    const p = await plugin();
    const { ctx, calls } = ctxWith(() => ({
      data: {
        issues: {
          nodes: [rawIssue({ id: 'b', identifier: 'ENG-2', createdAt: '2026-11-21T09:00:00.000Z', updatedAt: '2026-11-21T09:00:00.000Z' }), rawIssue({ updatedAt: '2026-11-21T08:00:00.000Z' })],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    }));
    const poller = p.pollers['issues']!;
    const first = await poller.poll(ctx, { cursor: null, params: {} });
    expect(first.events).toEqual([]);
    expect(calls).toHaveLength(0);
    const second = await poller.poll(ctx, { cursor: '2026-11-21T00:00:00.000Z', params: {} });
    expect(second.events.map((e) => e.event)).toEqual(['issue.updated', 'issue.created']);
    expect(second.events[0]!.payload).toMatchObject({ action: 'update', type: 'Issue', dedupeKey: issueDedupeKey('iss-1', 'update', '2026-11-21T08:00:00.000Z'), via: 'poll' });
    expect(second.events[1]!.payload).toMatchObject({ dedupeKey: 'linear:issue:b:create', issue: { identifier: 'ENG-2' } });
    expect(second.cursor).toBe('2026-11-21T09:00:00.000Z');
    expect((calls[0]!.variables['filter'] as { updatedAt: unknown }).updatedAt).toEqual({ gt: '2026-11-21T00:00:00.000Z' });
  });
});
