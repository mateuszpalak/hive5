import { describe, expect, it, vi } from 'vitest';
import type { AppContext, WebhookEvent } from '@hive/plugin-sdk';
import { createGitHubPlugin, settingsSchema, type GitHubSettings } from '../0.2.1/index.ts';
import { hiddenMarker, isHiveAuthored, signedByAgent } from '../0.2.1/extensions.ts';

const settings: GitHubSettings = settingsSchema.parse({ token: 'ghp_test', webhookSecret: 's', repos: [{ projectId: 'proj-1', repo: 'acme/web' }] });
const SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const repository = { full_name: 'acme/web' };
const NO_WAIT = [0, 0, 0];
const denied = { status: 403, body: { message: 'Resource not accessible by personal access token' } };

const pull = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: 'feat: login',
  body: 'x'.repeat(5000),
  html_url: 'https://github.com/acme/web/pull/7',
  state: 'open',
  user: { login: 'ala' },
  head: { ref: 'feat/login', sha: SHA, repo: { full_name: 'acme/web' } },
  base: { ref: 'main', sha: 'c'.repeat(40) },
  ...over,
});

type Answer = { status?: number; body: unknown };

function setup(answer: (path: string) => Answer) {
  const store = new Map<string, unknown>();
  const emitted: WebhookEvent[] = [];
  const calls: string[] = [];
  const ctx: AppContext<GitHubSettings> = {
    orgId: 'org-1',
    settings,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    kv: {
      get: async <T>(key: string) => store.get(key) as T | undefined,
      set: async (key, value) => void store.set(key, value),
      delete: async (key) => void store.delete(key),
    },
    fetch: (async (input: string | URL) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      const { status = 200, body } = answer(url.pathname);
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    emit: async (event, payload) => void emitted.push({ event, payload }),
  };
  const plugin = createGitHubPlugin({ checkDelaysMs: NO_WAIT, conflictDelaysMs: NO_WAIT });
  const send = async (event: string, body: unknown) => {
    const events = await plugin.webhook!.handle(ctx, { headers: { 'x-github-event': event }, rawBody: '', body, query: {} });
    await plugin.idle();
    return events;
  };
  return { plugin, ctx, emitted, calls, send };
}

const suite = { action: 'completed', check_suite: { head_sha: SHA }, repository };
const run = (name: string, conclusion: string | null, status = 'completed') => ({ name, status, conclusion, html_url: `https://github.com/acme/web/runs/${name}` });
const commit = { body: { commit: { committer: { date: '2026-12-28T10:00:00Z' } } } };

function checksApi(over: { runs?: unknown[]; statuses?: unknown[]; pulls?: unknown[]; checkRuns?: Answer; actions?: Answer; status?: Answer }) {
  return (path: string): Answer => {
    if (path.endsWith('/pulls')) return { body: over.pulls ?? [pull()] };
    if (path.endsWith('/check-runs')) return over.checkRuns ?? { body: { check_runs: over.runs ?? [] } };
    if (path.endsWith('/actions/runs')) return over.actions ?? denied;
    if (path.endsWith('/status')) return over.status ?? { body: { statuses: over.statuses ?? [] } };
    return commit;
  };
}

describe('github: checks finished', () => {
  it('reports the failed checks with the pull request, branch, commit and links', async () => {
    const g = setup(checksApi({ runs: [run('build', 'success'), run('lint', 'failure')], statuses: [{ context: 'deploy', state: 'error', target_url: 'https://ci/deploy' }] }));
    expect(await g.send('check_suite', suite)).toEqual([]);
    expect(g.emitted.map((e) => e.event)).toEqual(['checks.finished']);
    expect(g.emitted[0]!.payload).toMatchObject({
      repo: 'acme/web',
      projectId: 'proj-1',
      checks: {
        conclusion: 'failure',
        total: 3,
        failedCount: 2,
        failed: [
          { name: 'lint', conclusion: 'failure', url: 'https://github.com/acme/web/runs/lint' },
          { name: 'deploy', conclusion: 'error', url: 'https://ci/deploy' },
        ],
      },
      pr: { number: 7, head: 'feat/login', headSha: SHA, base: 'main', fork: false },
      dedupeKey: `github:acme/web#7:checks:${SHA}:failure`,
      deliverOnce: true,
      feedback: { subject: 'github:acme/web#7', kind: 'commit', at: '2026-12-28T10:00:00Z' },
    });
    expect(String((g.emitted[0]!.payload['pr'] as { body: string }).body).length).toBeLessThan(2100);
  });

  it('waits until every check has finished', async () => {
    const runs = [run('build', 'failure'), run('e2e', null, 'in_progress')];
    const g = setup(checksApi({ runs }));
    await g.send('check_suite', suite);
    expect(g.emitted).toEqual([]);
    runs[1] = run('e2e', 'success');
    await g.send('check_suite', suite);
    expect(g.emitted).toHaveLength(1);
  });

  it('ignores a late delivery for an older commit, a closed pull request and a commit without one', async () => {
    for (const pulls of [[pull({ head: { ref: 'feat/login', sha: NEW_SHA } })], [pull({ state: 'closed' })], []]) {
      const g = setup(checksApi({ pulls, runs: [run('build', 'failure')] }));
      await g.send('check_suite', suite);
      expect(g.emitted).toEqual([]);
      expect(g.calls).toHaveLength(1);
    }
  });

  it('merges a burst of deliveries for one commit into one read', async () => {
    const g = setup(checksApi({ runs: [run('build', 'success')] }));
    const status = { state: 'success', sha: SHA, repository };
    const request = (event: string, body: unknown) => g.plugin.webhook!.handle(g.ctx, { headers: { 'x-github-event': event }, rawBody: '', body, query: {} });
    await Promise.all([request('check_suite', suite), request('status', status), request('status', status)]);
    await g.plugin.idle();
    expect(g.emitted).toHaveLength(1);
  });

  it('does not count a cancelled check that ran again under the same name', async () => {
    const g = setup(checksApi({ runs: [run('build', 'cancelled'), run('build', 'success'), run('docs', 'skipped')] }));
    await g.send('check_suite', suite);
    expect(g.emitted[0]!.payload['checks']).toMatchObject({ conclusion: 'success', total: 2, failed: [] });
  });

  it('marks a branch from a fork, also when the fork is gone', async () => {
    for (const repo of [{ full_name: 'eve/web' }, null]) {
      const g = setup(checksApi({ pulls: [pull({ head: { ref: 'main', sha: SHA, repo } })], runs: [run('build', 'failure')] }));
      await g.send('check_suite', suite);
      expect(g.emitted[0]!.payload['pr']).toMatchObject({ fork: true, headRepo: repo?.full_name ?? null });
    }
  });

  it('reads GitHub Actions when the token cannot read checks, and reports a permission that is missing', async () => {
    const actions = setup(checksApi({ checkRuns: denied, actions: { body: { workflow_runs: [run('CI', 'failure')] } } }));
    await actions.send('check_suite', suite);
    expect(actions.emitted[0]!.payload['checks']).toMatchObject({ failed: [{ name: 'CI' }] });
    expect((await actions.plugin.webhook!.problems!(actions.ctx)).filter((p) => p.kind === 'permission')).toEqual([]);

    const none = setup(checksApi({ checkRuns: denied, actions: denied }));
    await none.send('check_suite', suite);
    expect(none.emitted).toEqual([]);
    expect(await none.plugin.webhook!.problems!(none.ctx)).toContainEqual({ kind: 'permission', name: 'Checks: read / Actions: read', triggers: ['checks.finished'], confirmed: true });
  });

  it('refuses a repository name that would change the API path', async () => {
    const g = setup(checksApi({}));
    await g.send('check_suite', { ...suite, repository: { full_name: '../user' } });
    expect(g.calls).toEqual([]);
  });
});

describe('github: merge conflicts', () => {
  it('checks the open pull requests of the pushed branch and waits for a late mergeable', async () => {
    let reads = 0;
    const g = setup((path) => {
      if (path.endsWith('/pulls')) return { body: [pull(), pull({ number: 8 })] };
      if (path.endsWith('/pulls/7')) return { body: pull({ mergeable: reads++ === 0 ? null : false }) };
      if (path.endsWith('/pulls/8')) return { body: pull({ number: 8, mergeable: true }) };
      return commit;
    });
    await g.send('push', { ref: 'refs/heads/main', repository });
    expect(g.emitted.map((e) => [e.event, e.payload['dedupeKey']])).toEqual([['merge_conflict.found', `github:acme/web#7:conflict:${SHA}`]]);
    expect(g.emitted[0]!.payload['conflict']).toEqual({ base: 'main', baseSha: 'c'.repeat(40) });
    expect(g.calls[0]).toContain('base=main');
    expect(g.calls[0]).toContain('per_page=30');
    expect(g.calls.filter((c) => c.endsWith('/pulls/8'))).toHaveLength(1);
  });

  it('gives up after a few reads when GitHub never decides', async () => {
    const g = setup(() => ({ body: pull({ mergeable: null }) }));
    await g.send('pull_request', { action: 'synchronize', pull_request: pull(), repository });
    expect(g.calls).toHaveLength(NO_WAIT.length);
    expect(g.emitted).toEqual([]);
  });

  it('does nothing for a deleted branch, a tag or a label change', async () => {
    const g = setup(() => ({ body: [] }));
    await g.send('push', { ref: 'refs/heads/main', deleted: true, repository });
    await g.send('push', { ref: 'refs/tags/v1', repository });
    await g.send('pull_request', { action: 'labeled', pull_request: pull(), repository });
    expect(g.calls).toEqual([]);
  });
});

describe('github: reviews', () => {
  const review = (over: Record<string, unknown> = {}) => ({
    action: 'submitted',
    review: { id: 55, state: 'CHANGES_REQUESTED', body: 'Please fix', html_url: 'https://github.com/r/55', commit_id: SHA, submitted_at: '2026-12-28T11:00:00Z', user: { login: 'bob' }, ...over },
    pull_request: pull(),
    repository,
  });
  const comment = (over: Record<string, unknown> = {}) => ({
    action: 'created',
    comment: { id: 90, pull_request_review_id: 55, body: 'nit', html_url: 'https://github.com/c/90', path: 'src/a.ts', line: 3, created_at: '2026-12-28T11:00:00Z', user: { login: 'bob' }, ...over },
    pull_request: pull(),
    repository,
  });
  const account = () => ({ body: { login: 'hive-bot' } });

  it('carries the review id, state and author', async () => {
    const [event] = await setup(account).send('pull_request_review', review());
    expect(event).toMatchObject({
      event: 'review.submitted',
      payload: {
        review: { id: 55, state: 'changes_requested', author: 'bob', body: 'Please fix', commitSha: SHA },
        pr: { number: 7, headSha: SHA },
        dedupeKey: 'github:acme/web#7:review:55',
        feedback: { kind: 'comment', byAgentAccount: false },
      },
    });
  });

  it('gives the comments of one review the same key', async () => {
    const g = setup(account);
    const [first] = await g.send('pull_request_review_comment', comment());
    const [second] = await g.send('pull_request_review_comment', comment({ id: 91 }));
    expect(first).toMatchObject({ event: 'review_comment.created', payload: { comment: { id: 90, reviewId: 55, path: 'src/a.ts', line: 3 } } });
    expect(second!.payload['dedupeKey']).toBe(first!.payload['dedupeKey']);
  });

  it('drops what Hive5 wrote and flags the accounts an agent may use', async () => {
    const g = setup(account);
    expect(await g.send('pull_request_review', review({ body: signedByAgent('Looks wrong') }))).toEqual([]);
    expect(await g.send('pull_request_review', review({ body: signedByAgent('') }))).toEqual([]);
    expect(await g.send('pull_request_review_comment', comment({ body: signedByAgent('nit') }))).toEqual([]);
    for (const login of ['ala', 'hive-bot']) {
      const [event] = await g.send('pull_request_review', review({ user: { login } }));
      expect(event!.payload['feedback']).toMatchObject({ byAgentAccount: true });
    }
    expect(g.calls.filter((c) => c === '/user')).toHaveLength(1);
  });

  it('ignores edits, closed pull requests and malformed payloads', async () => {
    const g = setup(account);
    expect(await g.send('pull_request_review', { ...review(), action: 'edited' })).toEqual([]);
    expect(await g.send('pull_request_review', { ...review(), pull_request: pull({ state: 'closed' }) })).toEqual([]);
    expect(await g.send('pull_request_review', { action: 'submitted', repository })).toEqual([]);
  });

  it('recognizes the hidden marker only at the end of a text', () => {
    expect(isHiveAuthored(`Done\n\n${hiddenMarker('k')}`)).toBe(true);
    expect(isHiveAuthored(`> ${hiddenMarker('k')}\nI disagree`)).toBe(false);
    expect(signedByAgent('    code')).toBe(`    code\n\n${hiddenMarker('agent-tool')}`);
  });
});

describe('github: missing webhook events', () => {
  const missing = async (g: ReturnType<typeof setup>) => (await g.plugin.webhook!.problems!(g.ctx)).filter((p) => p.kind === 'webhook_event').map((p) => [p.name, p.confirmed]);

  it('is unsure without a ping, certain after one, and forgets an event that arrived', async () => {
    const g = setup(checksApi({ pulls: [] }));
    expect((await missing(g)).map(([, confirmed]) => confirmed)).toEqual([false, false, false, false]);
    await g.send('ping', { hook: { events: ['pull_request', 'push', 'status'] } });
    expect(await missing(g)).toEqual([
      ['Check suites', true],
      ['Pull request reviews', true],
      ['Pull request review comments', true],
    ]);
    await g.send('check_suite', suite);
    expect((await missing(g)).map(([name]) => name)).toEqual(['Pull request reviews', 'Pull request review comments']);
    await g.send('ping', { hook: { events: ['check_suite', 'push', 'pull_request_review', 'pull_request_review_comment'] } });
    expect(await missing(g)).toEqual([['Statuses', false]]);
    await g.send('ping', { hook: { events: ['*'] } });
    expect(await missing(g)).toEqual([]);
  });
});
