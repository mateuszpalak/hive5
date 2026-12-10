import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@hive/plugin-sdk';
import { createSentryPlugin, noteMarker, settingsSchema, type SentrySettings } from '../0.1.0/index.ts';

const settings: SentrySettings = settingsSchema.parse({ authToken: 't', org: 'acme', projects: [{ projectId: 'proj-1', sentryProject: 'web' }] });
const KEY = 'run-1:comment:1';

function ctxWith(fetchImpl: typeof fetch): AppContext<SentrySettings> {
  return { orgId: 'org-1', settings, log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, fetch: fetchImpl, emit: vi.fn() };
}
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

const issue = (id: string, firstSeen: string, project = 'web') => ({ id, title: `Błąd ${id}`, firstSeen, project: { slug: project }, permalink: `https://sentry.io/i/${id}` });

describe('sentry: idempotency and polling', () => {
  it('sentry.comment adds a reference marker the check can find', async () => {
    const notes: { id: string; data: { text: string } }[] = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const text = (JSON.parse(String(init.body)) as { text: string }).text;
        notes.push({ id: 'n1', data: { text } });
        return json({ id: 'n1' });
      }
      return json(notes);
    }) as unknown as typeof fetch;
    const plugin = createSentryPlugin();
    const ctx = ctxWith(fetchImpl);
    const action = plugin.actions!['sentry.comment']!;
    await action.run(ctx, action.inputSchema.parse({ issueId: '42', text: 'Analiza gotowa', idempotencyKey: KEY }));
    expect(notes[0]!.data.text).toContain(noteMarker(KEY));
    await expect(plugin.actionChecks['sentry.comment']!.check(ctx, { issueId: '42', text: 'x' }, KEY)).resolves.toEqual({ status: 'found', output: { issueId: '42', noteId: 'n1' } });
    await expect(plugin.actionChecks['sentry.comment']!.check(ctx, { issueId: '42', text: 'x' }, 'other')).resolves.toEqual({ status: 'not_found' });
  });

  it('sentry.resolve check reports an already resolved issue', async () => {
    let status = 'resolved';
    const fetchImpl = vi.fn(async () => json({ id: '42', status })) as unknown as typeof fetch;
    const check = createSentryPlugin().actionChecks['sentry.resolve']!;
    await expect(check.check(ctxWith(fetchImpl), { issueId: '42' }, KEY)).resolves.toMatchObject({ status: 'found' });
    status = 'unresolved';
    await expect(check.check(ctxWith(fetchImpl), { issueId: '42' }, KEY)).resolves.toEqual({ status: 'not_found' });
  });

  it('polls new issues after a baseline, filtered by mapped projects, with the webhook dedupe key', async () => {
    let list: unknown[] = [issue('1', '2026-11-20T10:00:00Z')];
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      return json(list);
    }) as unknown as typeof fetch;
    const poller = createSentryPlugin().pollers['issues']!;
    const ctx = ctxWith(fetchImpl);
    const first = await poller.poll(ctx, { cursor: null, params: {} });
    expect(first.events).toEqual([]);
    expect(urls[0]).toContain('/api/0/organizations/acme/issues/?');
    expect(urls[0]).toContain('sort=new');
    list = [issue('3', '2026-11-21T12:00:00Z'), issue('2', '2026-11-21T11:00:00Z'), issue('9', '2026-11-21T11:30:00Z', 'other'), issue('1', '2026-11-20T10:00:00Z')];
    const second = await poller.poll(ctx, { cursor: first.cursor, params: {} });
    expect(second.events.map((e) => (e.payload['issue'] as { id: string }).id)).toEqual(['2', '3']);
    expect(second.events[0]).toMatchObject({ event: 'issue.created', payload: { dedupeKey: 'sentry:issue:2:created', projectId: 'proj-1', via: 'poll' } });
    expect(second.cursor).toBe('2026-11-21T12:00:00Z');
  });
});
