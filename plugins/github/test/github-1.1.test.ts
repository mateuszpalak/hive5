import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@hive/plugin-sdk';
import { createGitHubPlugin, parsePullCursor, pullEvents, settingsSchema, type GitHubSettings } from '../1.1.0/index.ts';
import { hasMarker, hiddenMarker, withMarker } from '../1.1.0/extensions.ts';

const settings: GitHubSettings = settingsSchema.parse({ token: 'ghp_test', webhookSecret: 's', repos: [{ projectId: 'proj-1', repo: 'acme/web' }] });
const KEY = '6f1c2b8e-1d4a-4c3b-9a55-0c7d2e3f4a5b:comment:1';

function ctxWith(fetchImpl: typeof fetch): AppContext<GitHubSettings> {
  return { orgId: 'org-1', settings, log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, fetch: fetchImpl, emit: vi.fn() };
}

const json = (data: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

const pull = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: 'feat: login',
  body: 'Adds login',
  html_url: 'https://github.com/acme/web/pull/7',
  state: 'open',
  user: { login: 'ala' },
  head: { ref: 'feat/login', sha: 'abc' },
  base: { ref: 'main' },
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-20T10:00:00Z',
  closed_at: null,
  ...over,
});

describe('github 1.1.0 — idempotent actions', () => {
  it('appends a hidden marker once', () => {
    expect(withMarker('Hej', KEY)).toBe(`Hej\n\n${hiddenMarker(KEY)}`);
    expect(withMarker(withMarker('Hej', KEY), KEY)).toBe(`Hej\n\n${hiddenMarker(KEY)}`);
    expect(withMarker('Hej', undefined)).toBe('Hej');
    expect(hasMarker(`x ${hiddenMarker(KEY)}`, KEY)).toBe(true);
    expect(hasMarker('x', KEY)).toBe(false);
  });

  it('github.comment posts the marker and the check finds it', async () => {
    const posted: string[] = [];
    const fetchImpl = vi.fn(async (url: URL | string, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === 'POST') {
        posted.push((JSON.parse(String(init.body)) as { body: string }).body);
        return json({ id: 99, html_url: 'https://github.com/acme/web/pull/7#issuecomment-99' });
      }
      if (u.includes('/issues/7/comments'))
        return json([
          { id: 1, html_url: 'u1', body: 'inny' },
          { id: 99, html_url: 'u99', body: posted[0] ?? '' },
        ]);
      return json([]);
    }) as unknown as typeof fetch;
    const plugin = createGitHubPlugin();
    const ctx = ctxWith(fetchImpl);
    const action = plugin.actions!['github.comment']!;
    await action.run(ctx, action.inputSchema.parse({ number: 7, body: 'Review gotowe', idempotencyKey: KEY }));
    expect(posted[0]).toContain(hiddenMarker(KEY));
    const found = await plugin.actionChecks['github.comment']!.check(ctx, { number: 7, body: 'Review gotowe' }, KEY);
    expect(found).toEqual({ status: 'found', output: { repo: 'acme/web', commentId: 99, url: 'u99' } });
    const missing = await plugin.actionChecks['github.comment']!.check(ctx, { number: 7, body: 'x' }, `${KEY}-other`);
    expect(missing).toEqual({ status: 'not_found' });
  });

  it('github.create_pr check: by head branch, unknown for a foreign open PR', async () => {
    const plugin = createGitHubPlugin();
    let pulls: unknown[] = [pull({ body: `Opis\n\n${hiddenMarker(KEY)}` })];
    const fetchImpl = vi.fn(async (url: URL | string) => {
      const u = new URL(String(url));
      expect(u.searchParams.get('head')).toBe('acme:feat/login');
      return json(pulls);
    }) as unknown as typeof fetch;
    const check = plugin.actionChecks['github.create_pr']!;
    const input = { title: 'x', head: 'feat/login' };
    await expect(check.check(ctxWith(fetchImpl), input, KEY)).resolves.toMatchObject({ status: 'found', output: { number: 7 } });
    pulls = [pull({ body: 'ręcznie' })];
    await expect(check.check(ctxWith(fetchImpl), input, KEY)).resolves.toMatchObject({ status: 'unknown' });
    pulls = [];
    await expect(check.check(ctxWith(fetchImpl), input, KEY)).resolves.toEqual({ status: 'not_found' });
  });
});

describe('github 1.1.0 — polling', () => {
  it('derives events from timestamps and head changes', () => {
    const since = '2026-11-20T09:00:00Z';
    expect(pullEvents(pull() as never, since, undefined)).toEqual(['opened']);
    expect(pullEvents(pull({ created_at: '2026-11-01T00:00:00Z', head: { ref: 'x', sha: 'new' } }) as never, since, 'old')).toEqual(['synchronize']);
    expect(pullEvents(pull({ created_at: '2026-11-01T00:00:00Z' }) as never, since, 'abc')).toEqual([]);
    expect(pullEvents(pull({ created_at: '2026-11-01T00:00:00Z', state: 'closed', closed_at: '2026-11-20T09:30:00Z' }) as never, since, 'abc')).toEqual(['closed']);
    expect(pullEvents(pull({ state: 'closed', closed_at: '2026-11-20T10:05:00Z' }) as never, since, undefined)).toEqual(['opened', 'closed']);
    expect(parsePullCursor('nonsense')).toBeNull();
  });

  it('first poll records a baseline, later polls emit webhook-shaped events', async () => {
    const plugin = createGitHubPlugin();
    let list: unknown[] = [pull({ number: 1, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-10T00:00:00Z', head: { ref: 'a', sha: 'a1' } })];
    const fetchImpl = vi.fn(async () => json(list)) as unknown as typeof fetch;
    const ctx = ctxWith(fetchImpl);
    const poller = plugin.pollers['pull_requests']!;
    const first = await poller.poll(ctx, { cursor: null, params: {} });
    expect(first.events).toEqual([]);
    const cursor = parsePullCursor(first.cursor)!;
    expect(cursor.heads).toEqual({ 'acme/web#1': 'a1' });

    list = [
      pull({ number: 2, created_at: '2026-11-21T08:00:00Z', updated_at: '2026-11-21T08:00:00Z', head: { ref: 'b', sha: 'b1' } }),
      pull({ number: 1, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-21T07:00:00Z', head: { ref: 'a', sha: 'a2' } }),
    ];
    const second = await poller.poll(ctx, { cursor: first.cursor, params: {} });
    expect(second.events.map((e) => e.event)).toEqual(['pull_request.synchronize', 'pull_request.opened']);
    const opened = second.events[1]!.payload;
    expect(opened).toMatchObject({ action: 'opened', repo: 'acme/web', projectId: 'proj-1', via: 'poll', dedupeKey: 'github:acme/web#2:opened:b1', pr: { number: 2 } });
    expect(parsePullCursor(second.cursor)!.since).toBe('2026-11-21T08:00:00Z');
  });

  it('webhook and polling share the dedupe key', async () => {
    const plugin = createGitHubPlugin();
    const p = pull();
    const [ev] = await plugin.webhook!.handle(ctxWith(vi.fn() as unknown as typeof fetch), {
      headers: { 'x-github-event': 'pull_request', 'x-github-delivery': 'd-1' },
      rawBody: '',
      body: { action: 'opened', pull_request: p, repository: { full_name: 'acme/web' }, sender: { login: 'ala' } },
      query: {},
    });
    expect(ev!.payload).toMatchObject({ dedupeKey: 'github:acme/web#7:opened:abc', via: 'webhook', deliveryId: 'd-1' });
  });

  it('fails clearly without repositories', async () => {
    const plugin = createGitHubPlugin();
    const ctx = { ...ctxWith(vi.fn() as unknown as typeof fetch), settings: settingsSchema.parse({ token: 't' }) };
    await expect(plugin.pollers['pull_requests']!.poll(ctx, { cursor: null, params: {} })).rejects.toThrow(/Brak repozytoriów/);
  });
});
