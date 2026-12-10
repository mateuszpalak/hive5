import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@hive/plugin-sdk';
import { createSentryPlugin, settingsSchema, verifySignature, type SentrySettings } from '../0.1.0/index.ts';
import { formatExceptions, stacktraceText, type SentryEvent } from '../0.1.0/stacktrace.ts';

const settings: SentrySettings = settingsSchema.parse({
  authToken: 'sntrys_test',
  org: 'acme',
  webhookSecret: 'client-secret',
  projects: [{ projectId: 'proj-1', sentryProject: 'backend' }],
});

function ctxWith(fetchImpl: typeof fetch): AppContext<SentrySettings> {
  return {
    orgId: 'org-1',
    settings,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
    fetch: fetchImpl,
    emit: vi.fn(),
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const issue = {
  id: '4512',
  shortId: 'BACKEND-1A',
  title: "TypeError: Cannot read properties of undefined (reading 'id')",
  culprit: 'src/users.ts in getUser',
  level: 'error',
  status: 'unresolved',
  web_url: 'https://acme.sentry.io/issues/4512/',
  count: '3',
  userCount: 2,
  project: { id: '1', slug: 'backend', name: 'Backend' },
  metadata: { type: 'TypeError', value: "Cannot read properties of undefined (reading 'id')" },
};

const event: SentryEvent = {
  eventID: 'ev1',
  groupID: '4512',
  title: issue.title,
  platform: 'node',
  release: { version: '1.2.3' },
  tags: [{ key: 'environment', value: 'production' }],
  entries: [
    {
      type: 'exception',
      data: {
        values: [
          {
            type: 'TypeError',
            value: "Cannot read properties of undefined (reading 'id')",
            stacktrace: {
              frames: [
                { filename: 'node:internal/process', function: 'processTicks', lineNo: 10, inApp: false },
                { filename: 'src/routes.ts', function: 'handler', lineNo: 42, inApp: true },
                {
                  filename: 'src/users.ts',
                  function: 'getUser',
                  lineNo: 7,
                  colNo: 12,
                  inApp: true,
                  context: [
                    [6, 'function getUser(u) {'],
                    [7, '  return u.profile.id;'],
                    [8, '}'],
                  ],
                },
              ],
            },
          },
        ],
      },
    },
    { type: 'breadcrumbs', data: { values: [{ category: 'http', message: 'GET /api/users/1', level: 'info' }] } },
    { type: 'request', data: { method: 'GET', url: 'https://api.acme.dev/users/1' } },
  ],
};

describe('sentry plugin', () => {
  it('verifies Sentry-Hook-Signature', () => {
    const raw = JSON.stringify({ a: 1 });
    const sig = createHmac('sha256', 'client-secret').update(raw).digest('hex');
    expect(verifySignature('client-secret', raw, sig)).toBe(true);
    expect(verifySignature('client-secret', raw, sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a'))).toBe(false);
    expect(verifySignature('', raw, sig)).toBe(false);
    expect(verifySignature('client-secret', raw, 'nope')).toBe(false);
  });

  it('maps issue webhooks to issue.<action> events with project + dedupe key', async () => {
    const p = createSentryPlugin();
    const body = { action: 'created', data: { issue }, actor: { name: 'Sentry' } };
    const raw = JSON.stringify(body);
    const req = { headers: { 'sentry-hook-resource': 'issue', 'sentry-hook-signature': createHmac('sha256', 'client-secret').update(raw).digest('hex') }, rawBody: raw, body, query: {} };
    const ctx = ctxWith(vi.fn());
    expect(await p.webhook!.verify(ctx, req)).toBe(true);
    const [ev] = await p.webhook!.handle(ctx, req);
    expect(ev!.event).toBe('issue.created');
    expect(ev!.payload).toMatchObject({
      projectId: 'proj-1',
      sentryProject: 'backend',
      issue: { id: '4512', shortId: 'BACKEND-1A', level: 'error', count: 3, url: 'https://acme.sentry.io/issues/4512/' },
      external: { kind: 'sentry', id: '4512' },
      dedupeKey: 'sentry:issue:4512:created',
    });
  });

  it('maps event alerts and ignores other resources', async () => {
    const p = createSentryPlugin();
    const ctx = ctxWith(vi.fn());
    const body = { action: 'triggered', data: { event: { issue_id: 99, title: 'Boom', web_url: 'https://x/99', event_id: 'e1' }, triggered_rule: 'Nowe błędy' } };
    const [ev] = await p.webhook!.handle(ctx, { headers: { 'sentry-hook-resource': 'event_alert' }, rawBody: '', body, query: {} });
    expect(ev).toMatchObject({ event: 'event_alert.triggered', payload: { issue: { id: '99', title: 'Boom' }, alert: { rule: 'Nowe błędy' } } });
    expect(await p.webhook!.handle(ctx, { headers: { 'sentry-hook-resource': 'installation' }, rawBody: '', body: {}, query: {} })).toEqual([]);
  });

  it('formats stacktraces most-recent-first with code context', () => {
    const ex = formatExceptions(event);
    expect(ex[0]!.frames.map((f) => f.function)).toEqual(['getUser', 'handler', 'processTicks']);
    expect(ex[0]!.frames[0]).toMatchObject({ location: 'src/users.ts:7:12', inApp: true, code: 'return u.profile.id;' });
    const text = stacktraceText(ex);
    expect(text).toContain("TypeError: Cannot read properties of undefined (reading 'id')");
    expect(text).toContain('→ at getUser (src/users.ts:7:12)');
    // truncation keeps in-app frames
    const many: SentryEvent = {
      entries: [
        {
          type: 'exception',
          data: { values: [{ type: 'E', value: 'v', stacktrace: { frames: [...Array.from({ length: 50 }, (_, i) => ({ function: `lib${i}`, inApp: false })), { function: 'mine', inApp: true }] } }] },
        },
      ],
    };
    const short = formatExceptions(many, 10);
    expect(short[0]!.frames).toHaveLength(10);
    expect(short[0]!.frames[0]!.function).toBe('mine');
    expect(stacktraceText(short)).toContain('… 41 frames omitted');
  });

  it('tools fetch the issue and latest event (with legacy fallback)', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      urls.push(u);
      if (u === 'https://sentry.io/api/0/organizations/acme/issues/4512/') return json(issue);
      if (u === 'https://sentry.io/api/0/organizations/acme/issues/4512/events/latest/') return json({ detail: 'not found' }, 404);
      if (u === 'https://sentry.io/api/0/issues/4512/events/latest/') return json(event);
      return json({ detail: 'nope' }, 404);
    }) as unknown as typeof fetch;
    const tools = Object.fromEntries(createSentryPlugin().tools!(ctxWith(fetchImpl)).map((t) => [t.name, t]));
    const call = { orgId: 'org-1', actingUserId: 'u' };
    const got = await tools['sentry_get_issue']!.handler({ issueId: '4512' }, call);
    expect(got.content).toMatchObject({ id: '4512', title: issue.title, project: 'backend', count: 3 });
    const latest = await tools['sentry_get_latest_event']!.handler({ issueId: '4512' }, call);
    expect(latest.content).toMatchObject({ eventId: 'ev1', release: '1.2.3', environment: 'production', request: { method: 'GET' } });
    expect((latest.content as { stacktrace: string }).stacktrace).toContain('getUser');
    expect(urls).toContain('https://sentry.io/api/0/issues/4512/events/latest/');
    await expect(tools['sentry_get_issue']!.handler({ issueId: 'missing' }, call)).rejects.toThrow(/Sentry API 404/);
  });

  it('actions: sentry.resolve', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe('PUT');
      expect(JSON.parse(String(init?.body))).toEqual({ status: 'resolved' });
      return json({ ...issue, status: 'resolved' });
    }) as unknown as typeof fetch;
    const p = createSentryPlugin();
    const out = await p.actions!['sentry.resolve']!.run(ctxWith(fetchImpl), { issueId: '4512' });
    expect(out).toEqual({ issueId: '4512', status: 'resolved' });
  });
});
