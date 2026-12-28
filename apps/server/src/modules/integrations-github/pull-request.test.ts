import { describe, expect, it } from 'vitest';
import { fetchPullRequest } from './pull-request.ts';

const answer = (over: Record<string, unknown> = {}, status = 200) =>
  (async () =>
    new Response(
      JSON.stringify({
        state: 'closed',
        html_url: 'https://github.com/acme/app/pull/7',
        merged_at: '2026-12-01T10:00:00Z',
        closed_at: '2026-12-01T10:00:00Z',
        merge_commit_sha: 'c0ffee',
        head: { repo: { full_name: 'Acme/App' } },
        ...over,
      }),
      { status },
    )) as typeof fetch;
const query = { repo: 'acme/app', number: 7 };

describe('a pull request on GitHub', () => {
  it('tells merged from closed and a fork from the repository itself', async () => {
    expect(await fetchPullRequest({ token: 'x' }, query, answer())).toEqual({
      state: 'merged',
      url: 'https://github.com/acme/app/pull/7',
      fromFork: false,
      mergedAt: '2026-12-01T10:00:00Z',
      closedAt: '2026-12-01T10:00:00Z',
      mergeCommit: 'c0ffee',
    });
    expect(await fetchPullRequest({ token: 'x' }, query, answer({ merged_at: null }))).toMatchObject({ state: 'closed', mergedAt: null, mergeCommit: null });
    expect(await fetchPullRequest({ token: 'x' }, query, answer({ head: { repo: { full_name: 'eve/app' } } }))).toMatchObject({ fromFork: true });
    expect(await fetchPullRequest({ token: 'x' }, query, answer({ head: { repo: null } }))).toMatchObject({ fromFork: true });
  });

  it('answers nothing without a token or with an invalid repository, and fails on an error', async () => {
    expect(await fetchPullRequest(null, query, answer())).toBeNull();
    expect(await fetchPullRequest({ token: 'x' }, { repo: '../x', number: 1 }, answer())).toBeNull();
    await expect(fetchPullRequest({ token: 'x' }, query, answer({}, 502))).rejects.toThrow('502');
  });
});
