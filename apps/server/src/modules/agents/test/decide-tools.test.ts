import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_BUDGET, type AgentDecision, type AuthTokenResponse, type HiveEventMap, type Id, type RunDecisionsResponse, type Task, type TasksService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-561 (D57) part 2: `request_decision` and `ask_choices` decide in a "Decide and report" run
 * (fake provider, real DB), record the decision with its checkpoint and, for a server worktree,
 * a snapshot on `refs/hive/decisions/<id>` in a real temporary git repository.
 */

let t: TestApp;
let pluginsDir: string;
let root: string;
let repo: string;
let projectId = '';
let ala: AuthTokenResponse;
let agentId = '';
const tasks = new Map<string, Task>();

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

const fakeTasks = { getTask: async (id: string) => tasks.get(id) ?? null } as unknown as TasksService;

type Handle = { runId: string; done: Promise<{ status: string }> };
const runAgent = (o: Record<string, unknown>) => (t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle> }).runAgent(agentId, o);

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const settings = { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, toolApprovalPolicy: 'wait', planFirstAtStart: false } as const;
const decideRun = (prompt: string, context: Record<string, unknown> = {}) => runAgent({ prompt, actingUserId: ala.user.id, context, longFlow: { settings, enabledBy: ala.user.id, via: 'app' } });
const tool = (name: string, input: unknown) => `tool:${name} ${JSON.stringify(input)}`;
const lastResult = async (runId: Id) => {
  const [row] = await t.db<{ result: string | null; status: string }[]>`SELECT result, status FROM agent_runs WHERE id = ${runId}`;
  return { status: row!.status, out: JSON.parse(row!.result ?? 'null') as Record<string, unknown> };
};
const decisionsOf = async (runId: Id) => (await api<RunDecisionsResponse>('GET', `/api/agents/runs/${runId}/decisions`, ala.token)).body;

const options = [{ label: 'date-fns', recommended: true }, { label: 'luxon' }];
const recorded: HiveEventMap['agent.decision.recorded'][] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-decide-'));
  repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('tasks', fakeTasks);
  t.bus.on('agent.decision.recorded', (p) => void recorded.push(p));
  ala = await t.login('ala@decide.test', 'Ala');
  const project = await api<{ project: { id: string; orgId: string } }>('POST', '/api/projects', ala.token, { name: 'Shop', settings: { repoPath: repo, defaultBranch: 'main' } });
  projectId = project.body.project.id;
  const agent = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Night worker', permissions: 'full' });
  agentId = agent.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  recorded.length = 0;
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
});

describe('PLQ-561 part 2: the tools decide in "Decide and report"', () => {
  it('request_decision records the recommended option, returns it at once and emits agent.decision.recorded', async () => {
    const h = await decideRun(tool('request_decision', { question: 'Which date library?', options, reason: 'Already a dependency.' }));
    await h.done;
    await t.bus.idle();
    const { status, out } = await lastResult(h.runId);
    expect(status).toBe('succeeded');
    expect(out).toMatchObject({ status: 'decided', decided_by: 'agent', key: 'A', choice: 'date-fns', reason: 'Already a dependency.' });
    const view = await decisionsOf(h.runId);
    expect(view.decisionMode).toBe('decide_and_report');
    expect(view.decisions).toHaveLength(1);
    const d = view.decisions[0]!;
    expect(d).toMatchObject({ id: out['decision_id'], source: 'request_decision', chosenKey: 'A', status: 'decided', impact: 'reversible', principalId: ala.user.id, payerId: ala.user.id });
    // no worktree: no snapshot; the turn is known
    expect(d.checkpoint).toEqual({ turn: 1 });
    expect(recorded.map((e) => e.decision.id)).toEqual([d.id]);
    // the system prompt and the tool descriptions explain the mode
    const session = fakeState().sessions.at(-1)! as { systemPrompt: string; tools: { name: string; description: string }[] };
    expect(session.systemPrompt).toContain('**Decide and report** mode');
    expect(session.systemPrompt).toContain('irreversible');
    expect(session.tools.find((x) => x.name === 'request_decision')!.description).toContain('mark exactly one as recommended');
  });

  it('ask_choices decides without a conversation and the run keeps going', async () => {
    const h = await decideRun(tool('ask_choices', { question: 'Layout?', options: [{ label: 'Tabs' }, { label: 'Sidebar', recommended: true }], reason: 'Fits phone width.' }));
    await h.done;
    const { status, out } = await lastResult(h.runId);
    expect(status).toBe('succeeded');
    expect(out).toMatchObject({ status: 'decided', key: 'B', choice: 'Sidebar' });
    const [d] = (await decisionsOf(h.runId)).decisions as [AgentDecision];
    expect(d).toMatchObject({ source: 'ask_choices', chosenKey: 'B', reason: 'Fits phone width.' });
  });

  it('an irreversible choice is not decided by the agent (it waits for a person; without chat here: the usual error)', async () => {
    const h = await decideRun(tool('request_decision', { question: 'Drop the table?', options, reason: 'x', impact: 'irreversible' }));
    await h.done;
    const { out } = await lastResult(h.runId);
    expect(JSON.stringify(out)).toContain('The module \\"chat\\" is not available');
    expect((await decisionsOf(h.runId)).decisions).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('a missing recommendation or reason is an error for the agent to fix; nothing is recorded', async () => {
    const h = await decideRun(tool('request_decision', { question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }));
    await h.done;
    const { status, out } = await lastResult(h.runId);
    expect(status).toBe('failed');
    expect(String(out)).toContain('mark exactly one option as recommended');
    expect((await decisionsOf(h.runId)).decisions).toEqual([]);
  });

  it('in ask mode the tools do not decide: the prompt has no decide rules and nothing is recorded', async () => {
    const h = await runAgent({
      prompt: tool('ask_choices', { question: 'Layout?', options: [{ label: 'Tabs' }, { label: 'Sidebar' }] }),
      actingUserId: ala.user.id,
      context: { channelId: crypto.randomUUID() },
    });
    await h.done;
    const view = await decisionsOf(h.runId);
    expect(view.decisionMode).toBe('ask');
    expect(view.decisions).toEqual([]);
    const session = fakeState().sessions.at(-1)! as { systemPrompt: string; tools: { name: string; description: string }[] };
    expect(session.systemPrompt).not.toContain('Decide and report');
    expect(session.tools.find((x) => x.name === 'ask_choices')!.description).toContain('end the turn');
  });

  it('a run in a server worktree snapshots it on refs/hive/decisions/<id> without touching the branch, index or files', async () => {
    const task = { id: crypto.randomUUID(), number: 3, title: 'Task 3', description: '', status: 'todo', orgId: (await t.identity.listOrgs(ala.user.id))[0]!.id, projectId } as unknown as Task;
    tasks.set(task.id, task);
    const context = { taskId: task.id, projectId };
    // turn 1 (ask mode) leaves uncommitted work and result version v1
    const first = await runAgent({ prompt: `write:src/new.ts ${JSON.stringify('export const n = 1;\n')}`, actingUserId: ala.user.id, context });
    await first.done;
    await t.bus.idle();
    const cwd = (await t.db<{ cwd: string }[]>`SELECT cwd FROM agent_runs WHERE id = ${first.runId}`)[0]!.cwd;
    const statusBefore = git(['status', '--porcelain'], cwd);
    const headBefore = git(['rev-parse', 'HEAD'], cwd);
    expect(statusBefore).toContain('src/new.ts');

    const h = await decideRun(tool('request_decision', { question: 'Which date library?', options, reason: 'Already a dependency.' }), context);
    await h.done;
    await t.bus.idle();
    const [d] = (await decisionsOf(h.runId)).decisions as [AgentDecision];
    const ref = `refs/hive/decisions/${d.id}`;
    const [review] = await t.db<{ id: Id }[]>`SELECT id FROM agent_result_reviews WHERE workspace = ${cwd}`;
    expect(d.checkpoint).toEqual({ turn: 1, worktreeRef: ref, reviewId: review!.id, version: 1 });
    expect(recorded[0]!.decision.checkpoint.worktreeRef).toBe(ref);
    // the snapshot has the uncommitted file, on top of the branch head, kept out of every branch
    expect(git(['show', `${ref}:src/new.ts`], cwd)).toBe('export const n = 1;');
    expect(git(['rev-parse', `${ref}^`], cwd)).toBe(headBefore);
    expect(git(['branch', '--contains', ref], cwd)).toBe('');
    // nothing changed for the agent
    expect(git(['rev-parse', 'HEAD'], cwd)).toBe(headBefore);
    expect(git(['status', '--porcelain'], cwd)).toBe(statusBefore);
  });
});
