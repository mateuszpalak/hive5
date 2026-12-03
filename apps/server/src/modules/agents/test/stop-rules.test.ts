import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentPermissionRule, AgentStopRule, AuthTokenResponse, PermissionRuleOptions, StopRulesListing } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails } from '../types.ts';
import { checkedOutBranch } from '../stop-rules.ts';

let t: TestApp;
let admin: AuthTokenResponse;
let ala: AuthTokenResponse;
let pluginsDir: string;
let projectId: string;
let otherProjectId: string;

interface Call {
  tool: string;
  input: unknown;
  title?: string;
}

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type Handle = { done: Promise<{ status: string; result: string | null }> };
const handleOf = (runId: string) => (t.services.agents as unknown as { getHandle(id: string): Handle | null }).getHandle(runId)!;

async function start(token: string, agentId: string, calls: Call[], project: string | null = projectId): Promise<string> {
  const res = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, token, { prompt: `calls:${JSON.stringify(calls)}`, ...(project ? { projectId: project } : {}) });
  expect(res.status).toBe(201);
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

const decide = (token: string, id: string, body: Record<string, unknown>) => api<{ approval: AgentApproval; rule?: AgentPermissionRule }>('POST', `/api/agents/approvals/${id}`, token, body);
const bash = (command: string): Call => ({ tool: 'Bash', input: { command }, title: `Run command: ${command}` });

async function newAgent(token: string, name: string, permissions: 'ask_first' | 'full'): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', token, { name, permissions });
  expect(res.status).toBe(201);
  return res.body.agent;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  admin = await t.login('owner@example.com', 'Ola Admin');
  ala = await t.login('ala@example.com', 'Ala');
  projectId = (await api<{ project: { id: string } }>('POST', '/api/projects', admin.token, { name: 'Shop' })).body.project.id;
  otherProjectId = (await api<{ project: { id: string } }>('POST', '/api/projects', admin.token, { name: 'Blog' })).body.project.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

describe('Stop rules (PLQ-434)', { timeout: 30_000 }, () => {
  it('"full access" allows everything except stop rules, which wait for a person with the rule named', async () => {
    const agent = await newAgent(ala.token, 'Fullie', 'full');
    const runId = await start(ala.token, agent.id, [bash('npm test'), bash('sudo git push --force origin main'), bash('ls -la')]);
    const approval = await asked(runId);
    expect(approval.title).toContain('git push --force');
    expect(approval.stopRule).toMatchObject({ id: 'git_force_push', builtin: true, label: 'Forced push (git push --force)' });
    // the executor got ask_first, so the server sees every call
    expect(fakeState().sessions[0]!.permissionMode).toBe('ask_first');
    // no "Always allow" for a stopped call
    const opts = await api<{ options: PermissionRuleOptions }>('GET', `/api/agents/approvals/${approval.id}/rule-options`, ala.token);
    expect(opts.body.options).toMatchObject({ eligible: false });
    expect(opts.body.options.eligible === false && opts.body.options.reason).toContain('Stop rule');
    expect((await decide(ala.token, approval.id, { decision: 'approve', rule: { key: 'bash_exact:sudo git push --force origin main', scope: 'agent' } })).status).toBe(400);
    // the API returns the stop rule on the approval
    const listed = await api<{ approvals: AgentApproval[] }>('GET', '/api/agents/approvals', ala.token);
    expect(listed.body.approvals.find((a) => a.id === approval.id)?.stopRule?.id).toBe('git_force_push');
    expect((await decide(ala.token, approval.id, { decision: 'approve' })).status).toBe(200);
    expect(await finished(runId)).toEqual([true, true, true]);
    // only the stopped call left an approval row: the rest ran as before
    const rows = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_approvals WHERE run_id = ${runId}`;
    expect(rows[0]!.n).toBe(1);
  });

  it('merging a pull request and pushing to the default branch wait for a person even with "full access" (D58)', async () => {
    const agent = await newAgent(ala.token, 'Merger', 'full');
    const runId = await start(ala.token, agent.id, [bash('git push origin feature'), bash('gh pr merge 42 --squash'), bash('git push origin HEAD:main')]);
    const merge = await asked(runId);
    expect(merge.stopRule).toMatchObject({ id: 'pr_merge', builtin: true });
    expect((await decide(ala.token, merge.id, { decision: 'approve' })).status).toBe(200);
    const push = await asked(runId);
    expect(push.stopRule).toMatchObject({ id: 'git_push_default_branch', builtin: true });
    expect((await decide(ala.token, push.id, { decision: 'reject' })).status).toBe(200);
    expect(await finished(runId)).toEqual([true, true, false]);
    // the feature branch push ran without asking
    const rows = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_approvals WHERE run_id = ${runId}`;
    expect(rows[0]!.n).toBe(2);
  });

  it('reads the branch checked out in a workspace on the server (D58)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hive-head-'));
    try {
      const repo = join(root, 'repo');
      await mkdir(join(repo, '.git'), { recursive: true });
      await writeFile(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      expect(await checkedOutBranch(repo)).toBe('main');
      // a worktree: .git is a file naming the real git directory
      const wt = join(root, 'wt');
      await mkdir(join(root, 'gitdirs', 'wt'), { recursive: true });
      await mkdir(wt);
      await writeFile(join(wt, '.git'), 'gitdir: ../gitdirs/wt\n');
      await writeFile(join(root, 'gitdirs', 'wt', 'HEAD'), 'ref: refs/heads/hive/agent/task-1\n');
      expect(await checkedOutBranch(wt)).toBe('hive/agent/task-1');
      // detached HEAD, no repository, a device's description instead of a path
      await writeFile(join(repo, '.git', 'HEAD'), '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n');
      expect(await checkedOutBranch(repo)).toBeNull();
      expect(await checkedOutBranch(root)).toBeNull();
      expect(await checkedOutBranch('local repository app on the device')).toBeNull();
      expect(await checkedOutBranch(null)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('a full-access run started by a webhook still asks for everything (D25 provenance)', async () => {
    const agent = await newAgent(ala.token, 'Webhooky', 'full');
    const handle = await t.services.agents.runAgent(agent.id, {
      prompt: `calls:${JSON.stringify([bash('npm test')])}`,
      actingUserId: ala.user.id,
      context: { projectId, automationId: crypto.randomUUID() },
    });
    const a = await asked(handle.runId);
    expect(a.stopRule ?? null).toBeNull();
    await decide(ala.token, a.id, { decision: 'reject' });
    expect(await finished(handle.runId)).toEqual([false]);
  });

  it('an existing "Always allow" rule never covers a stopped call', async () => {
    const agent = await newAgent(ala.token, 'Ruler', 'ask_first');
    const runId = await start(ala.token, agent.id, [bash('docker system df')]);
    const a = await asked(runId);
    const opts = (await api<{ options: Extract<PermissionRuleOptions, { eligible: true }> }>('GET', `/api/agents/approvals/${a.id}/rule-options`, ala.token)).body.options;
    const prefix = opts.proposals.find((p) => p.kind === 'bash_prefix')!;
    expect(prefix.pattern).toBe('docker system');
    expect((await decide(ala.token, a.id, { decision: 'approve', rule: { key: prefix.key, scope: 'project' } })).status).toBe(200);
    await finished(runId);
    // the rule allows `docker system df` from now on …
    expect(await finished(await start(ala.token, agent.id, [bash('docker system info')]))).toEqual([true]);
    // … until an admin adds a custom stop rule: then it stops again, with the rule named
    const created = await api<{ rule: AgentStopRule }>('POST', '/api/agents/stop-rules', admin.token, { label: 'Docker cleanup', pattern: 'docker system prune', projectId });
    expect(created.status).toBe(200);
    const r2 = await start(ala.token, agent.id, [bash('cd app && sudo docker system prune -af')]);
    const stopped = await asked(r2);
    expect(stopped.stopRule).toMatchObject({ id: created.body.rule.id, label: 'Docker cleanup', builtin: false });
    await decide(ala.token, stopped.id, { decision: 'reject' });
    expect(await finished(r2)).toEqual([false]);
    // project-scoped: another project is not stopped by it (and has no allow rule either)
    const r3 = await start(ala.token, agent.id, [bash('docker system prune')], otherProjectId);
    expect((await asked(r3)).stopRule ?? null).toBeNull();
    await decide(ala.token, (await asked(r3)).id, { decision: 'reject' });
    await finished(r3);
  });

  it('lists built-in and custom rules; only admins manage custom ones; built-ins cannot be removed', async () => {
    const list = await api<StopRulesListing>('GET', '/api/agents/stop-rules', ala.token);
    expect(list.status).toBe(200);
    expect(list.body.canManage).toBe(false);
    expect(list.body.builtin.map((r) => r.id)).toEqual(expect.arrayContaining(['git_force_push', 'rm_recursive', 'prod_migration', 'remote_code']));
    expect((await api('POST', '/api/agents/stop-rules', ala.token, { label: 'x', pattern: 'gh repo delete' })).status).toBe(403);

    expect((await api('POST', '/api/agents/stop-rules', admin.token, { label: 'Bad', pattern: 'rm -rf && ls' })).status).toBe(400);
    expect((await api('POST', '/api/agents/stop-rules', admin.token, { label: 'Bad', pattern: '* delete' })).status).toBe(400);
    expect((await api('POST', '/api/agents/stop-rules', admin.token, { label: 'Foreign', pattern: 'gh repo delete', projectId: crypto.randomUUID() })).status).toBe(404);
    const made = await api<{ rule: AgentStopRule }>('POST', '/api/agents/stop-rules', admin.token, { label: 'Repository deletion', pattern: '  gh   repo delete ', description: 'Irreversible.' });
    expect(made.status).toBe(200);
    expect(made.body.rule).toMatchObject({ pattern: 'gh repo delete', projectId: null, description: 'Irreversible.', createdBy: admin.user.id });
    expect((await api('POST', '/api/agents/stop-rules', admin.token, { label: 'Again', pattern: 'gh repo delete' })).status).toBe(409);

    const adminList = await api<StopRulesListing>('GET', '/api/agents/stop-rules', admin.token);
    expect(adminList.body.canManage).toBe(true);
    expect(adminList.body.custom.find((r) => r.id === made.body.rule.id)).toMatchObject({ createdByName: 'Ola Admin', projectName: null });

    // the org-wide rule stops a full-access run in any project
    const agent = await newAgent(ala.token, 'Gh', 'full');
    const runId = await start(ala.token, agent.id, [bash('gh repo delete acme/shop --yes')], otherProjectId);
    expect((await asked(runId)).stopRule).toMatchObject({ label: 'Repository deletion' });
    await decide(ala.token, (await asked(runId)).id, { decision: 'reject' });
    await finished(runId);

    expect((await api('DELETE', `/api/agents/stop-rules/${made.body.rule.id}`, ala.token)).status).toBe(403);
    expect((await api('DELETE', `/api/agents/stop-rules/${made.body.rule.id}`, admin.token)).status).toBe(200);
    expect((await api('DELETE', `/api/agents/stop-rules/${made.body.rule.id}`, admin.token)).status).toBe(404);
    expect((await api('DELETE', '/api/agents/stop-rules/git_force_push', admin.token)).status).toBe(400);
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${made.body.rule.id} ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(['agent.stop_rule.created', 'agent.stop_rule.revoked']);

    // removed: the next call runs without asking
    expect(await finished(await start(ala.token, agent.id, [bash('gh repo delete acme/shop --yes')], otherProjectId))).toEqual([true]);
  });
});
