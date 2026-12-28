import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sentryClient, SentryReadError } from './client.ts';
import { findDeploy, readReleaseHealth, versionNames } from './releases.ts';

const TOKEN = `sntrys_${randomUUID()}`;
const COMMIT = 'abc1234'.padEnd(40, 'f');
const MERGED = '2026-12-28T10:00:00.000Z';
const API = 'https://sentry.example/api/0/organizations/acme/';
const deploy = (dateFinished: string, environment = 'production') => ({ id: '1', environment, dateFinished, name: null, url: null });
const release = (version: string, dateCreated: string, over: object = {}) => ({ version, dateCreated, commitCount: 1, deployCount: 1, lastCommit: null, lastDeploy: deploy(dateCreated), ...over });

type Answer = unknown | Response;

function world(answers: Record<string, Answer>) {
  const calls: URL[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    const answer = answers[decodeURIComponent(url.href.replace(API, '').replace(/\?.*$/, ''))];
    if (answer instanceof Response) return answer;
    return answer === undefined ? new Response('{}', { status: 404 }) : Response.json(answer);
  }) as typeof fetch;
  const sentry = sentryClient({ authToken: TOKEN, org: 'acme', baseUrl: 'https://sentry.example/' }, fetchImpl)!;
  const paths = () => calls.map((u) => decodeURIComponent(u.href.replace(API, '').replace(/\?.*$/, '')));
  return { sentry, calls, paths };
}

const scope = { project: 'web', environment: 'production' };
const find = (answers: Record<string, Answer>, thorough = false) => {
  const w = world(answers);
  return { ...w, result: findDeploy(w.sentry, { ...scope, commit: COMMIT, mergedAt: MERGED, thorough }) };
};

describe('which deploy has the merge commit', () => {
  it('takes a release named after the commit and its deploy to the environment', async () => {
    const { result, paths } = find({
      'releases/': [release(`web@${COMMIT}`, '2026-12-28T10:05:00Z')],
      [`releases/web@${COMMIT}/deploys/`]: [deploy('2026-12-28T10:07:00Z', 'staging'), deploy('2026-12-28T10:20:00Z')],
    });
    expect(await result).toEqual({
      found: true,
      deploy: { version: `web@${COMMIT}`, url: `https://sentry.example/organizations/acme/releases/web%40${COMMIT}/?environment=production`, commits: 1, deployedAt: '2026-12-28T10:20:00.000Z' },
    });
    expect(paths()).toHaveLength(2);
  });

  it('otherwise reads the commits of the releases made after the merge, oldest first', async () => {
    const { result, paths } = find({
      'releases/': [release('v3', '2026-12-28T12:00:00Z'), release('v2', '2026-12-28T11:00:00Z'), release('v1', '2026-12-27T11:00:00Z')],
      'releases/v2/commits/': [{ id: '1'.repeat(40) }, { id: COMMIT }],
      'releases/v2/deploys/': [deploy('2026-12-28T11:10:00Z')],
    });
    expect(await result).toMatchObject({ found: true, deploy: { version: 'v2' } });
    expect(paths()).toEqual(['releases/', 'releases/v2/commits/', 'releases/v2/deploys/']);
  });

  it('a merge, a release without a deploy and a deploy elsewhere are not a deploy', async () => {
    expect(await find({ 'releases/': [] }).result).toEqual({ found: false, missing: 'no_release' });
    const elsewhere = { 'releases/': [release(COMMIT, '2026-12-28T10:05:00Z')], [`releases/${COMMIT}/deploys/`]: [deploy('2026-12-28T10:07:00Z', 'staging'), deploy('2026-12-20T10:07:00Z')] };
    expect(await find(elsewhere).result).toEqual({ found: false, missing: 'no_deploy' });
  });

  it('spends commit reads on undeployed releases only in the last, thorough look, and never more than ten', async () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`releases/r${i}/commits/`, []]));
    const releases = Array.from({ length: 30 }, (_, i) => release(`r${i}`, '2026-12-28T11:00:00Z', { lastDeploy: null }));
    const quick = find({ 'releases/': releases, ...many });
    await quick.result;
    expect(quick.calls).toHaveLength(1);
    const thorough = find({ 'releases/': releases, ...many }, true);
    await thorough.result;
    expect(thorough.calls).toHaveLength(11);
  });

  it('does not mistake words or other hashes in a version for the commit', () => {
    expect(versionNames(`app@1.2.3+${COMMIT.slice(0, 7)}`, COMMIT)).toBe(true);
    for (const version of ['app@1.2.3', 'abc123', '1234567', 'abc1234e', `${COMMIT}0`]) expect(versionNames(version, COMMIT)).toBe(false);
  });
});

describe('what Sentry says about the release', () => {
  const before = { from: '2026-12-28T05:00:00.000Z', to: '2026-12-28T10:00:00.000Z' };
  const after = { from: '2026-12-28T10:00:00.000Z', to: '2026-12-28T15:00:00.000Z' };
  const group = (status: string, n: number) => ({ by: { 'session.status': status }, totals: { 'sum(session)': n }, series: {} });
  const answers = {
    'releases/': [release('v2', '2026-12-28T10:05:00Z')],
    'sessions/': { groups: [group('healthy', 900), group('errored', 60), group('crashed', 30), group('abnormal', 10)], start: '', end: '' },
    'issues/': [{ id: '42', shortId: 'WEB-1', title: 'TypeError: jan@example.com', count: '25', permalink: 'javascript:alert(1)' }],
  };
  const read = (over: Record<string, Answer> = {}) => {
    const w = world({ ...answers, ...over });
    return { ...w, result: readReleaseHealth(w.sentry, { ...scope, version: 'v2', before, after }) };
  };

  it('counts every session that is not healthy, all releases before and only this one after', async () => {
    const { result, calls } = read();
    expect(await result).toEqual({
      otherReleases: [],
      before: { ...before, sessions: 1000, errored: 100 },
      after: { ...after, sessions: 1000, errored: 100 },
      newIssues: { count: 1, more: false, top: [{ id: '42', shortId: 'WEB-1', title: 'TypeError: jan@example.com', events: 25, url: 'https://sentry.example/organizations/acme/issues/42/' }] },
    });
    const sessions = calls.filter((u) => u.pathname.endsWith('/sessions/')).map((u) => Object.fromEntries(u.searchParams));
    expect(sessions).toMatchObject([
      { project: 'web', environment: 'production', start: before.from, end: before.to },
      { project: 'web', environment: 'production', start: after.from, end: after.to, query: 'release:"v2"' },
    ]);
    expect(sessions[0]).not.toHaveProperty('query');
  });

  it('finds another release deployed in either period, also behind a later deploy to staging', async () => {
    expect((await read({ 'releases/': [...answers['releases/'], release('v1', '2026-12-28T06:00:00Z')] }).result).otherReleases).toEqual(['v1']);
    expect((await read({ 'releases/': [...answers['releases/'], release('old', '2026-12-20T06:00:00Z')] }).result).otherReleases).toEqual([]);
    const hidden = release('v3', '2026-12-28T11:00:00Z', { deployCount: 2, lastDeploy: deploy('2026-12-28T12:00:00Z', 'staging') });
    const found = await read({ 'releases/': [hidden], 'releases/v3/deploys/': [deploy('2026-12-28T11:00:00Z')] }).result;
    expect(found.otherReleases).toEqual(['v3']);
  });

  it.each([
    [429, { 'retry-after': '120' }, 'rate_limited'],
    [403, {}, 'no_permission'],
    [401, {}, 'no_permission'],
    [500, {}, 'failed'],
  ])('HTTP %i is an answer without data, and says nothing about the token', async (status, headers, reason) => {
    const err = await read({ 'sessions/': new Response(JSON.stringify({ detail: TOKEN }), { status, headers }) }).result.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SentryReadError);
    expect(err).toMatchObject({ reason });
    expect(JSON.stringify(err) + String(err)).not.toContain(TOKEN);
    if (err instanceof SentryReadError && status === 429) expect(Math.round((Date.parse(err.retryAt!) - Date.now()) / 1000)).toBeCloseTo(120, -1);
  });

  it('an answer in another shape is a failure, not zero errors', async () => {
    expect(await read({ 'sessions/': { groups: [{ by: {}, totals: {} }] } }).result.catch((e: unknown) => e)).toMatchObject({ reason: 'failed' });
  });
});
