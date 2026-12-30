import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createMerges } from './merges.ts';

const orgId = randomUUID();
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const SHA = 'a'.repeat(40);
const PULL = '/repos/acme/web/pulls/7';
const pull = (over: object = {}) => ({
  number: 7,
  html_url: 'https://github.com/acme/web/pull/7',
  title: 'Add export',
  state: 'open',
  draft: false,
  mergeable: true,
  mergeable_state: 'clean',
  merged_at: null,
  merged_by: null,
  merge_commit_sha: 'f'.repeat(40),
  requested_reviewers: [{ login: 'cara' }],
  requested_teams: [],
  head: { sha: SHA, ref: 'hive/a', repo: { full_name: 'acme/web' } },
  base: { ref: 'main' },
  ...over,
});
const repo = { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: true, permissions: { push: true } };

type Answer = { status?: number; body?: unknown } | Error;

function world(answers: Record<string, Answer> = {}) {
  const calls: { method: string; path: string; body: unknown; contentType: string | null }[] = [];
  const all: Record<string, Answer> = { [PULL]: { body: pull() }, '/repos/acme/web': { body: repo }, '/user': { body: { login: 'hive-bot' } }, [`${PULL}/reviews`]: { body: [] }, ...answers };
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input).replace('https://api.github.com', '');
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : null, contentType: new Headers(init?.headers).get('content-type') });
    const answer = all[path.replace(/\?.*$/, '')] ?? { status: 404, body: { message: 'Not Found' } };
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { calls, merges: createMerges({ settingsOf: async () => ({ token: TOKEN }), fetch: fetchImpl }) };
}

const read = (answers: Record<string, Answer> = {}) => world(answers).merges.candidate(orgId, { repo: 'acme/web', number: 7 });
const request = { repo: 'acme/web', number: 7, headSha: SHA, method: 'squash' } as const;
const mergeWith = (answer: Answer) => world({ [`${PULL}/merge`]: answer }).merges.merge(orgId, request);

describe('what a person sees before a merge', () => {
  it('reads the head commit, the allowed ways to merge, the account of the token and the reviews', async () => {
    const reviews = [
      { state: 'CHANGES_REQUESTED', user: { login: 'ala' } },
      { state: 'APPROVED', user: { login: 'bob' } },
      { state: 'APPROVED', user: { login: 'ala' } },
      { state: 'COMMENTED', user: { login: 'ala' } },
      { state: 'DISMISSED', user: { login: 'bob' } },
    ];
    expect(await read({ [`${PULL}/reviews`]: { body: reviews } })).toMatchObject({
      state: 'open',
      headSha: SHA,
      mergeState: 'ready',
      methods: ['squash', 'rebase'],
      tokenCanWrite: true,
      tokenAccount: 'hive-bot',
      mergeCommit: null,
      reviews: { approvedBy: ['ala'], changesRequestedBy: [], waitingFor: ['cara'] },
    });
  });

  it.each([
    ['blocked', 'blocked'],
    ['behind', 'behind'],
    ['unstable', 'ready'],
    ['unknown', 'checking'],
    ['something_new', 'checking'],
  ])('mergeable_state %s is %s', async (state, expected) => {
    expect((await read({ [PULL]: { body: pull({ mergeable_state: state }) } })).mergeState).toBe(expected);
  });

  it('conflicts and a draft are never ready', async () => {
    expect((await read({ [PULL]: { body: pull({ mergeable: false }) } })).mergeState).toBe('conflicts');
    expect((await read({ [PULL]: { body: pull({ draft: true }) } })).mergeState).toBe('draft');
  });

  it('a token that cannot see the merge settings or cannot push cannot merge', async () => {
    expect(await read({ '/repos/acme/web': { body: { permissions: { push: true } } } })).toMatchObject({ tokenCanWrite: false, methods: [] });
    expect((await read({ '/repos/acme/web': { body: { ...repo, permissions: { push: false } } } })).tokenCanWrite).toBe(false);
  });

  it('a token of a GitHub App has no account name', async () => {
    expect((await read({ '/user': { status: 403, body: {} } })).tokenAccount).toBeNull();
  });
});

describe('finding the pull request of a branch', () => {
  it('ignores forks and other branches', async () => {
    const on = (number: number, ref: string, full_name: string) => ({ number, html_url: `https://github.com/acme/web/pull/${number}`, head: { ref, repo: { full_name } } });
    const { merges, calls } = world({ '/repos/acme/web/pulls': { body: [on(1, 'hive/a', 'Acme/Web'), on(2, 'hive/a', 'eve/web'), on(3, 'hive/b', 'acme/web')] } });
    expect((await merges.openOnBranch(orgId, { repo: 'acme/web', branch: 'hive/a' })).map((p) => p.number)).toEqual([1]);
    expect(calls[0]!.path).toContain('state=open&head=acme%3Ahive%2Fa');
  });
});

describe('the merge itself', () => {
  it('sends exactly the commit the person saw and nothing that goes around branch protection', async () => {
    const { merges, calls } = world({ [`${PULL}/merge`]: { body: { merged: true, sha: 'c1' } } });
    expect(await merges.merge(orgId, request)).toEqual({ status: 'merged', commit: 'c1' });
    expect(calls).toEqual([{ method: 'PUT', path: `${PULL}/merge`, body: { sha: SHA, merge_method: 'squash' }, contentType: 'application/json' }]);
  });

  it.each([
    [409, 'Head branch was modified', 'head_moved'],
    [405, 'Required status check "build" is expected.', 'not_allowed'],
    [422, 'Validation failed', 'not_allowed'],
    [403, 'Resource not accessible by personal access token', 'no_permission'],
    [403, 'You have exceeded a secondary rate limit', 'not_allowed'],
    [404, 'Not Found', 'no_permission'],
  ])('a refusal %i "%s" is %s', async (status, message, reason) => {
    expect(await mergeWith({ status, body: { message } })).toEqual({ status: 'refused', reason, message });
  });

  it('never passes on something that looks like the token', async () => {
    const result = await mergeWith({ status: 405, body: { message: `Refused for ${TOKEN}` } });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it.each([[{ status: 502 }], [new Error('timeout')], [{ status: 200, body: { odd: true } }]])('an unclear answer is not a merge', async (answer) => {
    expect(await mergeWith(answer)).toEqual({ status: 'unknown' });
  });
});
