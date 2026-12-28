import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readinessChanges,
  type AuthTokenResponse,
  type ProjectReadinessResponse,
  type ReadinessCheck,
  type ReadinessTaskResponse,
  type RepoEnvironmentTrial,
  type RepoReadiness,
  type RepoReadinessResponse,
  type Task,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';

const SHA = 'a'.repeat(40);

let t: TestApp;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;
let projectId: string;
let githubRepoId: string;
let folder: string;
let trial: RepoEnvironmentTrial;
let github: { files: Record<string, string>; branchProtected: boolean; rules: unknown; status: Record<string, number>; checkRuns: unknown[]; calls: string[] };

async function api<T>(method: string, url: string, who: AuthTokenResponse, payload?: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api${url}`, headers: t.bearer(who.token), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

function githubAnswer(path: string): { status: number; body: unknown } {
  const failed = Object.entries(github.status).find(([part]) => path.includes(part));
  if (failed) return { status: failed[1], body: {} };
  const files = Object.entries(github.files);
  if (path.includes('/check-runs')) return { status: 200, body: { check_runs: github.checkRuns } };
  if (path.includes('/commits/')) return { status: 200, body: { statuses: [] } };
  if (path.includes('/rules/branches/')) return { status: 200, body: github.rules };
  if (path.includes('/branches/')) return { status: 200, body: { commit: { sha: SHA }, protected: github.branchProtected } };
  if (path.includes('/git/trees/')) return { status: 200, body: { truncated: false, tree: files.map(([p, text], i) => ({ path: p, type: 'blob', sha: `f${i}`, size: text.length })) } };
  const blob = /\/git\/blobs\/f(\d+)$/.exec(path);
  if (blob) return { status: 200, body: { encoding: 'base64', content: Buffer.from(files[Number(blob[1])]![1]).toString('base64') } };
  return { status: 200, body: { default_branch: 'main' } };
}

const check = async (repoId: string, who = admin) => api<RepoReadinessResponse>('POST', `/readiness/repos/${repoId}/check`, who);
const readiness = async (repoId: string) => (await check(repoId)).body.readiness;
const item = (r: RepoReadiness, name: ReadinessCheck) => r.report!.items.find((i) => i.check === name);
const addRepo = async (body: object) => (await api<{ repo: { id: string } }>('POST', `/projects/${projectId}/repos`, admin, body)).body.repo.id;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' });

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'hive-readiness-')));
  t = await createTestApp({ modules: ['apps', 'automations', 'integrations-github', 'tasks', 'readiness'], env: { HIVE_REPO_ROOTS: folder } });
  t.services.provide('runners', { ...new FakeRunners().service(), environmentTrial: async () => trial });
  admin = await t.login('ada@example.com', 'Ada');
  member = await t.login('ben@example.com', 'Ben');
  projectId = (await api<{ project: { id: string } }>('POST', '/projects', admin, { name: 'Shop' })).body.project.id;
  githubRepoId = await addRepo({ name: 'web', slug: 'web', source: 'acme/web' });
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    github.calls.push(path);
    const { status, body } = githubAnswer(path);
    return new Response(JSON.stringify(body), { status });
  });
});

beforeEach(async () => {
  trial = { configured: false, outcome: null };
  github = { files: { 'package.json': JSON.stringify({ scripts: {} }) }, branchProtected: false, rules: [], status: {}, checkRuns: [], calls: [] };
});

const connectGithub = (enabled: boolean) => api('PUT', '/automations/integrations/github', admin, { enabled, settings: { token: 'ghp_test', webhookSecret: 'whsec' } });

afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.close();
  await rm(folder, { recursive: true, force: true });
});

describe('repository readiness (PLQ-919, D187)', () => {
  it('without the GitHub app everything about files is not checked, not missing', async () => {
    const r = await readiness(githubRepoId);
    expect(r.report!.items.filter((i) => i.check !== 'commands').every((i) => i.state === 'unknown' && i.reason === 'github_off')).toBe(true);
    expect(item(r, 'commands')).toMatchObject({ state: 'problem', reason: 'not_set' });
    expect(github.calls).toEqual([]);
  });

  it('reads GitHub, says what is missing, and a second check shows what changed', async () => {
    await connectGithub(true);
    const first = await readiness(githubRepoId);
    expect(first.report).toMatchObject({ branch: 'main', commit: SHA, checkedBy: { name: 'Ada' } });
    expect(first.report!.items.map((i) => `${i.check}:${i.state}`)).toEqual([
      'instructions:problem',
      'commands:problem',
      'tests:problem',
      'lint:problem',
      'types:problem',
      'ci:problem',
      'branch_protection:problem',
    ]);
    github.files['AGENTS.md'] = '# Rules';
    github.rules = [{ type: 'pull_request' }];
    github.checkRuns = [{ name: 'build', status: 'completed', conclusion: 'success' }];
    trial = { configured: true, outcome: { state: 'ready', step: null, at: '2026-12-28T08:00:00.000Z' } };
    const second = await readiness(githubRepoId);
    expect(readinessChanges(second.previous!, second.report!).map((c) => c.check)).toEqual(['instructions', 'commands', 'ci', 'branch_protection']);
    expect(item(second, 'commands')).toMatchObject({ state: 'ok', reason: 'worked', at: '2026-12-28T08:00:00.000Z' });
    expect(item(second, 'ci'), 'CI set up outside the repository').toMatchObject({ state: 'ok', reason: 'checks_seen' });
  });

  it('commands are judged by a run, never by being entered', async () => {
    trial = { configured: true, outcome: null };
    expect(item(await readiness(githubRepoId), 'commands')).toMatchObject({ state: 'unknown', reason: 'not_used' });
    trial = { configured: true, outcome: { state: 'failed', step: 'setup', at: '2026-12-28T08:00:00.000Z' } };
    expect(item(await readiness(githubRepoId), 'commands')).toMatchObject({ state: 'problem', reason: 'failed_setup' });
  });

  it('what GitHub refuses is not checked', async () => {
    github.status = { '/rules/branches/': 403 };
    expect(item(await readiness(githubRepoId), 'branch_protection')).toMatchObject({ state: 'unknown', reason: 'github_no_access' });
    github.status = { '/check-runs': 500 };
    expect(item(await readiness(githubRepoId), 'ci')).toMatchObject({ state: 'unknown', reason: 'ci_not_visible' });
    github.status = { '/git/trees/': 502 };
    expect(item(await readiness(githubRepoId), 'tests')).toMatchObject({ state: 'unknown', reason: 'read_failed' });
    github.status = { '/branches/main': 404 };
    expect(item(await readiness(githubRepoId), 'tests')).toMatchObject({ state: 'unknown', reason: 'no_branch' });
    github.status = { '/repos/acme/web': 404 };
    expect(item(await readiness(githubRepoId), 'tests')).toMatchObject({ state: 'unknown', reason: 'github_no_access' });
  });

  it('reads the committed files of an allowed server folder; other hosts are not checked', async () => {
    git('init', '-q', '-b', 'main');
    await writeFile(join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git('add', '.');
    git('commit', '-qm', 'x');
    await mkdir(join(folder, '.github/workflows'), { recursive: true });
    await writeFile(join(folder, 'AGENTS.md'), 'not committed');
    const local = await readiness(await addRepo({ name: 'local', slug: 'local', sourceKind: 'path', source: folder }));
    expect(item(local, 'tests')).toMatchObject({ state: 'ok', evidence: 'package.json: test' });
    expect(item(local, 'instructions')).toMatchObject({ state: 'problem', reason: 'not_found' });
    expect(item(local, 'ci'), 'CI of another host may exist').toMatchObject({ state: 'unknown', reason: 'ci_not_visible' });
    expect(item(local, 'branch_protection')).toMatchObject({ state: 'unknown', reason: 'not_on_github' });
    const elsewhere = await readiness(await addRepo({ name: 'gl', slug: 'gl', sourceKind: 'url', source: 'https://gitlab.com/acme/x.git' }));
    expect(item(elsewhere, 'tests')).toMatchObject({ state: 'unknown', reason: 'other_host' });
  });

  it('admins check, members read, and strangers to the repository get nothing', async () => {
    expect((await check(githubRepoId, member)).status).toBe(403);
    expect((await check(crypto.randomUUID())).status).toBe(404);
    const seen = (await api<ProjectReadinessResponse>('GET', `/readiness/projects/${projectId}`, member)).body;
    expect(seen.canCheck).toBe(false);
    expect(seen.repos.find((r) => r.repoId === githubRepoId)!.report).not.toBeNull();
    const [org] = await t.db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Other', 'other') RETURNING id`;
    const [foreign] = await t.db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${org!.id}, 'Secret', 'secret') RETURNING id`;
    expect((await api('GET', `/readiness/projects/${foreign!.id}`, member)).status).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: `/api/readiness/projects/${projectId}` })).statusCode).toBe(401);
  });

  it('"Fix it" makes one ordinary task that nobody and nothing starts, and only for a found problem', async () => {
    await readiness(githubRepoId);
    const fix = (name: string) => api<ReadinessTaskResponse>('POST', `/readiness/repos/${githubRepoId}/tasks`, member, { check: name });
    const created = await fix('tests');
    expect(created.body.reused).toBe(false);
    const { task } = (await api<{ task: Task }>('GET', `/tasks/${created.body.taskId}`, member)).body;
    expect(task).toMatchObject({ title: 'Add tests and a test command to web', repoId: githubRepoId, projectId, assignee: null, createdBy: { kind: 'user', id: member.user.id } });
    expect((await fix('tests')).body).toEqual({ taskId: task.id, reused: true });
    const seen = (await api<ProjectReadinessResponse>('GET', `/readiness/projects/${projectId}`, member)).body;
    expect(seen.repos.find((r) => r.repoId === githubRepoId)!.openTasks).toEqual([{ check: 'tests', taskId: task.id }]);
    github.files['AGENTS.md'] = 'x';
    await readiness(githubRepoId);
    expect((await fix('instructions')).status).toBe(409);
    expect((await fix('anything')).status).toBe(400);
  });

  it('keeps the last ten reports of a repository', async () => {
    await t.db`INSERT INTO readiness_reports (org_id, repo_id, items, created_at) SELECT org_id, id, '[]', now() - interval '1 day' FROM project_repos, generate_series(1, 20) WHERE id = ${githubRepoId}`;
    await readiness(githubRepoId);
    expect((await t.db`SELECT 1 FROM readiness_reports WHERE repo_id = ${githubRepoId}`).length).toBe(10);
  });
});
