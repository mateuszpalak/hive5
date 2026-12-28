import { describe, expect, it } from 'vitest';
import { checkRunState, commitStatusState, fetchCiChecks, mergeChecks } from './ci-checks.ts';

describe('CI checks from GitHub', () => {
  it('maps check runs and statuses', () => {
    expect(checkRunState({ status: 'in_progress', conclusion: null })).toBe('pending');
    expect(checkRunState({ status: 'completed', conclusion: 'success' })).toBe('success');
    expect(checkRunState({ status: 'completed', conclusion: 'skipped' })).toBe('success');
    expect(checkRunState({ status: 'completed', conclusion: 'timed_out' })).toBe('failure');
    expect(commitStatusState('error')).toBe('failure');
    expect(commitStatusState('pending')).toBe('pending');
    expect(
      mergeChecks(
        [
          { name: 'build', status: 'completed', conclusion: 'failure' },
          { name: 'Build', status: 'completed', conclusion: 'success' },
        ],
        [
          { context: 'ci/lint', state: 'success', target_url: 'https://ci/x' },
          { context: 'build', state: 'success' },
        ],
      ),
    ).toEqual([
      { name: 'build', state: 'failure', url: null },
      { name: 'ci/lint', state: 'success', url: 'https://ci/x' },
    ]);
  });

  it('reads the head commit of a PR with the org token', async () => {
    const urls: string[] = [];
    const fake = (async (url: string | URL, init?: RequestInit) => {
      urls.push(String(url));
      expect((init?.headers as Record<string, string>)['authorization']).toMatch(/^Bearer /);
      const u = String(url);
      const body = u.endsWith('/pulls/7')
        ? { head: { sha: 'abc' } }
        : u.includes('/check-runs')
          ? { check_runs: [{ name: 'build', status: 'completed', conclusion: 'success', html_url: 'https://gh/run' }] }
          : { statuses: [{ context: 'deploy', state: 'pending' }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const res = await fetchCiChecks({ token: 'tkn', apiUrl: 'https://ghe.local/api/v3/' }, { repo: 'acme/app', pullNumber: 7 }, fake);
    expect(res).toEqual({
      configured: true,
      repo: 'acme/app',
      ref: 'abc',
      checks: [
        { name: 'build', state: 'success', url: 'https://gh/run' },
        { name: 'deploy', state: 'pending', url: null },
      ],
    });
    expect(urls[0]).toBe('https://ghe.local/api/v3/repos/acme/app/pulls/7');
    expect(await fetchCiChecks({}, { repo: 'acme/app', ref: 'x' }, fake)).toMatchObject({ configured: false });
    expect(await fetchCiChecks({ token: 't' }, { repo: '../etc', ref: 'x' }, fake)).toMatchObject({ error: 'Invalid repository: ../etc' });
    const withTree = (async (url: string | URL) => {
      const u = String(url);
      const body = u.endsWith('/commits/main') ? { sha: 'c0ffee', commit: { tree: { sha: 'tree1' } } } : u.includes('/commits/c0ffee/check-runs') ? { check_runs: [] } : { statuses: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    expect(await fetchCiChecks({ token: 't' }, { repo: 'a/b', ref: 'main', withTree: true }, withTree)).toEqual({ configured: true, repo: 'a/b', ref: 'c0ffee', checks: [], treeSha: 'tree1' });
    const failing = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    expect(await fetchCiChecks({ token: 't' }, { repo: 'a/b', ref: 'x' }, failing)).toMatchObject({ configured: true, checks: [], error: 'GitHub responded 500' });
  });
});
