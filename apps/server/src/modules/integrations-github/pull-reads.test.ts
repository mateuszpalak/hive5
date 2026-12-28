import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { failedPart, withoutSecrets } from './failed-log.ts';
import { createPullReads } from './pull-reads.ts';

const orgId = randomUUID();
const LOG_HOST = 'https://logs.example.com/job/77';

function fakeGithub(answers: Record<string, { status?: number; body?: unknown; location?: string }>) {
  const calls: { url: string; authorization: string | null; redirect: string | undefined }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: new Headers(init?.headers).get('authorization'), redirect: init?.redirect });
    const answer = answers[url.replace('https://api.github.com', '').replace(/\?.*$/, '')] ?? { status: 404, body: {} };
    const body = typeof answer.body === 'string' ? answer.body : answer.body === undefined ? null : JSON.stringify(answer.body);
    return new Response(body, { status: answer.status ?? 200, headers: answer.location ? { location: answer.location } : {} });
  }) as typeof fetch;
  return { calls, reads: createPullReads({ settingsOf: async () => ({ token: 'tkn' }), fetch: fetchImpl }) };
}

describe('who may ask an agent for changes', () => {
  it.each([
    ['admin', true],
    ['write', true],
    ['read', false],
    ['none', false],
  ])('permission %s: %s', async (permission, allowed) => {
    const { reads } = fakeGithub({ '/repos/acme/web/collaborators/bob/permission': { body: { permission } } });
    expect(await reads.canWrite(orgId, { repo: 'acme/web', login: 'bob' })).toBe(allowed);
  });

  it('a stranger has none, and an error is not an answer', async () => {
    expect(await fakeGithub({}).reads.canWrite(orgId, { repo: 'acme/web', login: 'eve' })).toBe(false);
    const down = fakeGithub({ '/repos/acme/web/collaborators/bob/permission': { status: 502, body: {} } });
    await expect(down.reads.canWrite(orgId, { repo: 'acme/web', login: 'bob' })).rejects.toThrow('502');
  });
});

describe('failed checks', () => {
  it('downloads the job log without sending the token to the log host', async () => {
    const { calls, reads } = fakeGithub({
      '/repos/acme/web/commits/abc/check-runs': {
        body: {
          check_runs: [
            { name: 'unit', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/web/actions/runs/1/job/77' },
            { name: 'lint', status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/web/actions/runs/1/job/78' },
          ],
        },
      },
      '/repos/acme/web/commits/abc/status': { body: { statuses: [] } },
      '/repos/acme/web/actions/jobs/77/logs': { status: 302, location: LOG_HOST },
      [LOG_HOST]: { body: '2026-12-28T09:00:00.0000000Z expected 1, got 2\n2026-12-28T09:00:00.0000000Z ##[error]exit code 1\n' },
    });
    expect(await reads.failedChecks(orgId, { repo: 'acme/web', sha: 'abc' })).toEqual([
      { name: 'unit', conclusion: 'failure', url: 'https://github.com/acme/web/actions/runs/1/job/77', log: 'expected 1, got 2\n##[error]exit code 1' },
    ]);
    expect(calls.find((c) => c.url.endsWith('/logs'))).toMatchObject({ redirect: 'manual', authorization: 'Bearer tkn' });
    expect(calls.find((c) => c.url === LOG_HOST)).toMatchObject({ authorization: null });
  });

  it('works without the log when GitHub refuses it', async () => {
    const { reads } = fakeGithub({
      '/repos/acme/web/commits/abc/check-runs': {
        body: {
          check_runs: [{ name: 'unit', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/web/actions/runs/1/job/77', output: { title: '2 tests failed', summary: null } }],
        },
      },
      '/repos/acme/web/commits/abc/status': { body: { statuses: [] } },
      '/repos/acme/web/actions/jobs/77/logs': { status: 403, body: {} },
    });
    expect(await reads.failedChecks(orgId, { repo: 'acme/web', sha: 'abc' })).toMatchObject([{ log: '2 tests failed' }]);
  });
});

describe('the part of a log that goes into a prompt', () => {
  it('hides what looks like a secret', () => {
    const fakes = [`ghp_${'a'.repeat(36)}`, `AKIA${'B'.repeat(16)}`, `eyJ${'c'.repeat(20)}.${'d'.repeat(20)}`];
    const text = withoutSecrets(`${fakes.join('\n')}\npassword=hunter2hunter2\npostgres://app:s3cretpass@db/x\nAuthorization: Bearer ${'e'.repeat(20)}`);
    for (const secret of [...fakes, 'hunter2hunter2', 's3cretpass', 'e'.repeat(20)]) expect(text).not.toContain(secret);
  });

  it('keeps the end around the last error and stays small', () => {
    const log = failedPart(`${'noise\n'.repeat(5_000)}real cause\n##[error]failed\n${'cleanup\n'.repeat(5_000)}`);
    expect(log.length).toBeLessThanOrEqual(6_000);
    expect(log).toContain('real cause\n##[error]failed');
    expect(log.match(/cleanup/g)).toHaveLength(5);
  });
});
