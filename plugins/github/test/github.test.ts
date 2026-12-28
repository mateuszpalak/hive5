import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext, AppPlugin, PluginHost } from '@hive/plugin-sdk';
import plugin, { createGitHubPlugin, resolveRepo, settingsSchema, verifySignature, type GitHubSettings } from '../0.2.0/index.ts';
import { hiddenMarker } from '../0.2.0/extensions.ts';

const settings: GitHubSettings = settingsSchema.parse({
  token: 'ghp_test',
  webhookSecret: 's3cret',
  repos: [{ projectId: 'proj-1', repo: 'acme/web' }],
});

function ctxWith(fetchImpl: typeof fetch, s: GitHubSettings = settings): AppContext<GitHubSettings> {
  return {
    orgId: 'org-1',
    settings: s,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
    fetch: fetchImpl,
    emit: vi.fn(),
  };
}

function json(data: unknown, init: ResponseInit & { headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers: { 'content-type': 'application/json', ...init.headers } });
}

const pr = {
  number: 7,
  title: 'feat: login',
  body: 'Adds login',
  html_url: 'https://github.com/acme/web/pull/7',
  state: 'open',
  draft: false,
  user: { login: 'ala' },
  head: { ref: 'feat/login', sha: 'abc123' },
  base: { ref: 'main' },
  additions: 10,
  deletions: 2,
  changed_files: 3,
};

describe('github plugin', () => {
  it('default export is an app plugin', async () => {
    expect(plugin.kind).toBe('app');
    const instance = (await plugin.create({} as PluginHost)) as AppPlugin;
    expect(instance.slug).toBe('github');
    expect(Object.keys(instance.actions ?? {})).toEqual(['github.comment', 'github.create_pr']);
  });

  it('settings: defaults and validation', () => {
    expect(settings.apiUrl).toBe('https://api.github.com');
    expect(settingsSchema.safeParse({ token: '' }).success).toBe(false);
    expect(settingsSchema.safeParse({ token: 'x', defaultRepo: 'not a repo' }).success).toBe(false);
  });

  it('resolves the repository from input, project mapping and default', () => {
    expect(resolveRepo(settings, { repo: 'x/y' })).toBe('x/y');
    expect(resolveRepo(settings, { projectId: 'proj-1' })).toBe('acme/web');
    expect(resolveRepo(settings, { projectId: 'other' })).toBe('acme/web');
    const many = settingsSchema.parse({
      token: 't',
      repos: [
        { projectId: 'a', repo: 'a/a' },
        { projectId: 'b', repo: 'b/b' },
      ],
    });
    expect(() => resolveRepo(many, {})).toThrow(/which repository to use/);
    expect(() => resolveRepo(settings, { repo: 'bad' })).toThrow(/Invalid repository/);
    for (const repo of ['../user', 'acme/..', './web', 'acme/.', 'acme/web/../x']) expect(() => resolveRepo(settings, { repo }), repo).toThrow(/Invalid repository/);
    expect(resolveRepo(settings, { repo: 'acme/.github' })).toBe('acme/.github');
  });

  it('verifies HMAC signatures', () => {
    const body = '{"a":1}';
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(verifySignature('s3cret', body, sig)).toBe(true);
    expect(verifySignature('s3cret', `${body} `, sig)).toBe(false);
    expect(verifySignature('other', body, sig)).toBe(false);
    expect(verifySignature('', body, sig)).toBe(false);
    expect(verifySignature('s3cret', body, undefined)).toBe(false);
    expect(verifySignature('s3cret', body, 'sha256=zz')).toBe(false);
  });

  it('turns pull_request webhooks into events (and ignores ping)', async () => {
    const p = createGitHubPlugin();
    const ctx = ctxWith(vi.fn());
    const body = { action: 'opened', pull_request: pr, repository: { full_name: 'acme/web' }, sender: { login: 'ala' } };
    const raw = JSON.stringify(body);
    const headers = { 'x-github-event': 'pull_request', 'x-github-delivery': 'd-1', 'x-hub-signature-256': `sha256=${createHmac('sha256', 's3cret').update(raw).digest('hex')}` };
    expect(await p.webhook!.verify(ctx, { headers, rawBody: raw, body, query: {} })).toBe(true);
    const events = await p.webhook!.handle(ctx, { headers, rawBody: raw, body, query: {} });
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toBe('pull_request.opened');
    expect(events[0]!.payload).toMatchObject({
      repo: 'acme/web',
      projectId: 'proj-1',
      pr: { number: 7, title: 'feat: login', author: 'ala', head: 'feat/login', base: 'main' },
      external: { kind: 'github', id: 'acme/web#7' },
      dedupeKey: 'github:acme/web#7:opened:abc123',
    });
    expect(await p.webhook!.handle(ctx, { headers: { 'x-github-event': 'ping' }, rawBody: '{}', body: {}, query: {} })).toEqual([]);
  });

  it('tools call the GitHub REST API', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, init: init ?? {} });
      const accept = (init?.headers as Record<string, string>)['accept'];
      if (u.endsWith('/repos/acme/web/pulls/7') && accept === 'application/vnd.github.diff') return new Response('diff --git a/x b/x\n+hello', { headers: { 'content-type': 'text/plain' } });
      if (u.endsWith('/repos/acme/web/pulls/7')) return json(pr);
      if (u.includes('/repos/acme/web/pulls/7/files')) return json([{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '@@ +1 @@' }]);
      if (u.endsWith('/repos/acme/web/issues/7/comments')) return json({ id: 99, html_url: 'https://github.com/c/99' }, { status: 201 });
      if (u.endsWith('/repos/acme/web/pulls/7/reviews')) return json({ id: 5, html_url: 'https://github.com/r/5', state: 'COMMENTED' });
      return json({ message: 'Not Found' }, { status: 404 });
    }) as unknown as typeof fetch;
    const ctx = ctxWith(fetchImpl);
    const tools = Object.fromEntries(createGitHubPlugin().tools!(ctx).map((t) => [t.name, t]));
    expect(Object.keys(tools)).toEqual(['github_get_pr', 'github_get_pr_diff', 'github_list_files', 'github_comment_pr', 'github_create_review']);
    const call = { orgId: 'org-1', actingUserId: 'u', projectId: 'proj-1' };

    const got = await tools['github_get_pr']!.handler({ number: 7 }, call);
    expect(got.content).toMatchObject({ repo: 'acme/web', number: 7, author: 'ala', changedFiles: 3 });
    expect((calls[0]!.init.headers as Record<string, string>)['authorization']).toBe('Bearer ghp_test');

    const diff = await tools['github_get_pr_diff']!.handler({ number: 7 }, call);
    expect(diff.content).toContain('+hello');

    const files = await tools['github_list_files']!.handler({ number: 7, includePatch: true }, call);
    expect(files.content).toMatchObject({ files: [{ filename: 'src/a.ts', patch: '@@ +1 @@' }], truncated: false });

    const comment = await tools['github_comment_pr']!.handler({ number: 7, body: 'LGTM' }, call);
    expect(comment.content).toEqual({ id: 99, url: 'https://github.com/c/99' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ body: `LGTM\n\n${hiddenMarker('agent-tool')}` });

    const review = await tools['github_create_review']!.handler(
      tools['github_create_review']!.inputSchema.parse({ number: 7, event: 'REQUEST_CHANGES', body: 'Popraw', comments: [{ path: 'src/a.ts', line: 1, body: 'nit' }] }),
      call,
    );
    expect(review.content).toMatchObject({ id: 5, state: 'COMMENTED' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({
      event: 'REQUEST_CHANGES',
      body: `Popraw\n\n${hiddenMarker('agent-tool')}`,
      comments: [{ path: 'src/a.ts', line: 1, body: `nit\n\n${hiddenMarker('agent-tool')}` }],
    });

    await expect(tools['github_get_pr']!.handler({ repo: 'acme/missing', number: 1 }, call)).rejects.toThrow(/GitHub API 404/);
  });

  it('actions: github.comment and github.create_pr (default base branch)', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/repos/acme/web') && (init?.method ?? 'GET') === 'GET') return json({ default_branch: 'develop' });
      if (u.endsWith('/repos/acme/web/pulls')) {
        const body = JSON.parse(String(init?.body)) as { head: string; base: string };
        return json({ ...pr, number: 8, head: { ref: body.head, sha: 'x' }, base: { ref: body.base } }, { status: 201 });
      }
      if (u.endsWith('/issues/7/comments')) return json({ id: 1, html_url: 'u' });
      return json({}, { status: 404 });
    }) as unknown as typeof fetch;
    const p = createGitHubPlugin();
    const ctx = ctxWith(fetchImpl);
    const created = await p.actions!['github.create_pr']!.run(ctx, p.actions!['github.create_pr']!.inputSchema.parse({ projectId: 'proj-1', title: 'Fix', head: 'fix/bug' }));
    expect(created).toMatchObject({ repo: 'acme/web', number: 8, base: 'develop', head: 'fix/bug' });
    const commented = await p.actions!['github.comment']!.run(ctx, p.actions!['github.comment']!.inputSchema.parse({ number: '7', body: 'Hej' }));
    expect(commented).toMatchObject({ repo: 'acme/web', commentId: 1 });
  });

  it('testConnection reports inaccessible repositories', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/user')) return json({ login: 'bot' });
      return json({ message: 'Not Found' }, { status: 404 });
    }) as unknown as typeof fetch;
    const res = await createGitHubPlugin().testConnection!(ctxWith(fetchImpl));
    expect(res.ok).toBe(false);
    expect(res.message).toContain('acme/web');
  });
});
