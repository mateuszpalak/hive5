import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentPermissionRule, AuthTokenResponse, PermissionRuleOptions, ProjectRepo } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails } from '../types.ts';

/** PLQ-458 (D36): file „Zawsze pozwalaj” rules belong to one repository of the project. */

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

async function gitRepo(dir: string): Promise<string> {
  await mkdir(join(dir, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], dir);
  await writeFile(join(dir, 'src', 'a.ts'), 'a');
  git(['add', '.'], dir);
  git(['commit', '-qm', 'init'], dir);
  return dir;
}

interface Call {
  tool: string;
  input: unknown;
}

let t: TestApp;
let ala: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let projectId: string;
let repos: ProjectRepo[];
let agent: AgentDetails;

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(ala.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type Handle = { done: Promise<{ status: string; result: string | null }> };
const handleOf = (runId: string) => (t.services.agents as unknown as { getHandle(id: string): Handle | null }).getHandle(runId)!;

async function start(calls: Call[], body: Record<string, unknown>): Promise<string> {
  const res = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: `calls:${JSON.stringify(calls)}`, projectId, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.run.id;
}

async function asked(runId: string): Promise<AgentApproval> {
  for (let i = 0; i < 750; i++) {
    const [row] = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending' ORDER BY created_at LIMIT 1`;
    if (row) {
      await t.bus.idle();
      return row;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`run ${runId} did not ask`);
}

async function finished(runId: string): Promise<boolean[]> {
  const done = await handleOf(runId).done;
  await t.bus.idle();
  return JSON.parse(done.result ?? '[]') as boolean[];
}

const repo = (slug: string) => repos.find((r) => r.slug === slug)!;
const edit = (path: string): Call => ({ tool: 'Edit', input: { file_path: `{cwd}/${path}` } });
const bash = (command: string): Call => ({ tool: 'Bash', input: { command } });

/** a run that asks once, then the rule picked from the proposals is saved */
async function createRule(call: Call, body: Record<string, unknown>, pick: (o: Extract<PermissionRuleOptions, { eligible: true }>) => string, scope: 'agent' | 'project' = 'agent') {
  const runId = await start([call], body);
  const approval = await asked(runId);
  const opts = await api<{ options: PermissionRuleOptions }>('GET', `/api/agents/approvals/${approval.id}/rule-options`);
  if (!opts.body.options.eligible) throw new Error(opts.body.options.reason);
  const res = await api<{ rule: AgentPermissionRule }>('POST', `/api/agents/approvals/${approval.id}`, { decision: 'approve', rule: { key: pick(opts.body.options), scope } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(await finished(runId)).toEqual([true]);
  return { rule: res.body.rule, options: opts.body.options };
}

/** runs the calls; every call that asks is rejected. Result: which calls went through */
async function runRejecting(calls: Call[], body: Record<string, unknown>): Promise<boolean[]> {
  const runId = await start(calls, body);
  const done = handleOf(runId).done;
  let settled = false;
  void done.then(() => (settled = true));
  for (;;) {
    const [row] = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending' LIMIT 1`;
    if (row) await api('POST', `/api/agents/approvals/${row.id}`, { decision: 'reject' });
    if (settled) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  return finished(runId);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-rule-repo-'));
  const web = await gitRepo(join(root, 'web'));
  const payments = await gitRepo(join(root, 'payments'));
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  ala = await t.login('ala@example.com', 'Ala');
  projectId = (await api<{ project: { id: string } }>('POST', '/api/projects', { name: 'Sklep' })).body.project.id;
  for (const [slug, dir] of [
    ['web', web],
    ['payments', payments],
  ] as const) {
    const r = await api<{ repos: ProjectRepo[] }>('POST', `/api/projects/${projectId}/repos`, { name: slug, slug, role: 'service', sourceKind: 'url', source: `file://${dir}` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    repos = r.body.repos;
  }
  agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Dev', permissions: 'ask_first' })).body.agent;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
});

describe('file rules per repository (PLQ-458)', { timeout: 60_000 }, () => {
  it('binds a file rule to the run repository and matches it only there', async () => {
    const { rule, options } = await createRule(edit('src/a.ts'), { repoId: repo('web').id }, (o) => o.proposals.find((p) => p.pattern === 'src/**')!.key);
    expect(options).toMatchObject({ eligible: true, repo: { id: repo('web').id, name: 'web', slug: 'web' } });
    expect((options as Extract<PermissionRuleOptions, { eligible: true }>).proposals[1]!.allows).toContain('Tylko w repozytorium web.');
    expect(rule).toMatchObject({ kind: 'edit_path', pattern: 'src/**', projectId, repoId: repo('web').id, repoName: 'web', repoSlug: 'web' });
    const [runRow] = await t.db<{ repoId: string | null }[]>`SELECT repo_id FROM agent_runs WHERE id = (SELECT run_id FROM agent_approvals WHERE id = ${rule.sourceApprovalId})`;
    expect(runRow?.repoId).toBe(repo('web').id);

    // the same repository: allowed without asking
    expect(await runRejecting([edit('src/b.ts')], { repoId: repo('web').id })).toEqual([true]);
    // another repository of the same project: asks (and is rejected here)
    expect(await runRejecting([edit('src/b.ts')], { repoId: repo('payments').id })).toEqual([false]);

    const audit = await t.db<{ data: { repoId?: string } }[]>`SELECT data FROM audit_log WHERE action = 'agent.permission_rule.created' AND target = ${rule.id}`;
    expect(audit[0]?.data.repoId).toBe(repo('web').id);
  });

  it('keeps command rules per project, across repositories', async () => {
    const { rule, options } = await createRule(bash('npm run lint'), { repoId: repo('web').id }, (o) => o.proposals.find((p) => p.kind === 'bash_prefix')!.key);
    expect(rule).toMatchObject({ kind: 'bash_prefix', repoId: null });
    expect(options).toMatchObject({ eligible: true, repo: { id: repo('web').id } });
    expect(await runRejecting([bash('npm run lint -- --fix')], { repoId: repo('payments').id })).toEqual([true]);
  });

  it('a project-wide file rule also stays in its repository; the same path can be allowed in each repository', async () => {
    const pay = await createRule(edit('lib/x.ts'), { repoId: repo('payments').id }, (o) => o.proposals[0]!.key, 'project');
    expect(pay.rule).toMatchObject({ scope: 'project', repoId: repo('payments').id, pattern: 'lib/x.ts' });
    const web = await createRule(edit('lib/x.ts'), { repoId: repo('web').id }, (o) => o.proposals[0]!.key, 'project');
    expect(web.rule.id).not.toBe(pay.rule.id);
    expect(web.rule.repoId).toBe(repo('web').id);
  });

  it('lists and filters rules by repository; deleting the repository removes its rules', async () => {
    const all = await api<{ rules: AgentPermissionRule[] }>('GET', `/api/agents/permission-rules?projectId=${projectId}`);
    expect(all.status).toBe(200);
    expect(all.body.rules.filter((r) => r.kind === 'edit_path').map((r) => r.repoName)).toEqual(expect.arrayContaining(['web', 'payments']));
    const pay = await api<{ rules: AgentPermissionRule[] }>('GET', `/api/agents/permission-rules?repoId=${repo('payments').id}`);
    expect(pay.body.rules.map((r) => [r.kind, r.pattern, r.repoSlug])).toEqual([['edit_path', 'lib/x.ts', 'payments']]);
    expect((await api('GET', '/api/agents/permission-rules?repoId=nope')).status).toBe(400);

    const before = await t.db<{ id: string }[]>`SELECT id FROM agent_permission_rules WHERE repo_id = ${repo('payments').id}`;
    expect(before).toHaveLength(1);
    expect((await api('DELETE', `/api/projects/${projectId}/repos/${repo('payments').id}`)).status).toBeLessThan(300);
    const after = await t.db<{ id: string }[]>`SELECT id FROM agent_permission_rules WHERE id = ${before[0]!.id}`;
    expect(after).toHaveLength(0);
    // the command rule (per project) is still there
    const left = await api<{ rules: AgentPermissionRule[] }>('GET', `/api/agents/permission-rules?projectId=${projectId}`);
    expect(left.body.rules.some((r) => r.kind === 'bash_prefix')).toBe(true);
  });

  it('refuses a repository on a rule that is not a file rule (database check)', async () => {
    const [org] = await t.db<{ orgId: string }[]>`SELECT org_id FROM projects WHERE id = ${projectId}`;
    await expect(
      t.db`INSERT INTO agent_permission_rules (org_id, project_id, repo_id, agent_id, kind, pattern) VALUES (${org!.orgId}, ${projectId}, ${repo('web').id}, ${agent.id}, 'bash_exact', 'ls')`,
    ).rejects.toThrow(/agent_permission_rules_repo_kind_check/);
  });
});
