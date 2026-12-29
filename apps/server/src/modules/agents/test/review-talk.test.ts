import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  reviewBriefResponseSchema,
  reviewTalkResponseSchema,
  type AuthTokenResponse,
  type ResultReview,
  type ReviewBrief,
  type ReviewFlowStep,
  type ReviewTalk,
  type Task,
  type TasksService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { devicesWithRepository } from './device-git.ts';
import type { ModuleContext } from '../../../sdk.ts';
import { recordFlow } from '../review-flow.ts';
import type { AgentDetails } from '../types.ts';

let t: TestApp;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let projectId: string;
let orgId: string;
const tasks = new Map<string, Task>();
const remembered: { content: string; visibility?: string; tags?: string[] }[] = [];

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV }).trim();
const fakeTasks = { getTask: async (id: string) => tasks.get(id) ?? null } as unknown as TasksService;
const write = (path: string, content: string) => `write:${path} ${JSON.stringify(content)}`;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function finish(runId: string): Promise<void> {
  await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(runId)?.done;
  await t.bus.idle();
}

async function createAgent(name: string): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `${name} ${crypto.randomUUID().slice(0, 4)}`, permissions: 'full' });
  expect(res.status).toBe(201);
  return res.body.agent;
}

let nextTask = 200;
async function resultOf(agent: AgentDetails, prompt: string): Promise<ResultReview> {
  const number = nextTask++;
  const task = { id: crypto.randomUUID(), number, title: 'Refunds', description: 'Support gives money back from an order.', status: 'todo', orgId, projectId } as unknown as Task;
  tasks.set(task.id, task);
  const { runId } = await t.services.agents.runAgent(agent.id, { prompt, actingUserId: owner.user.id, context: { taskId: task.id, projectId } });
  await finish(runId);
  return (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review;
}

const url = (id: string, rest: string) => `/api/agents/reviews/${id}/${rest}`;
async function briefOf(id: string, version: number): Promise<ReviewBrief> {
  const { body } = await api<{ brief: ReviewBrief }>('GET', url(id, `brief?version=${version}`), owner.token);
  expect(reviewBriefResponseSchema.safeParse(body).success).toBe(true);
  return body.brief;
}
async function talkOf(id: string, version = 1, who = owner): Promise<ReviewTalk> {
  const { body } = await api<ReviewTalk>('GET', url(id, `talk?version=${version}`), who.token);
  expect(reviewTalkResponseSchema.safeParse(body).success).toBe(true);
  return body;
}
const REFUND = write('src/refund.ts', 'export const refund = (order: string) => order;\n');
const line = (path: string) => ({ path, side: 'new', start: 1, end: 1 });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-review-talk-'));
  const repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'README.md'), 'hello\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t, devicesWithRepository({ root, repo, branchOf: (taskId) => `hive/task-${tasks.get(taskId)!.number}` }));
  for (const name of ['tasks', 'chatTasks', 'agentTasks'] as const) t.services.provide(name, fakeTasks as never);
  t.services.provide('knowledge', {
    remember: async (input: (typeof remembered)[number]) => {
      remembered.push(input);
      return { id: crypto.randomUUID(), ...input };
    },
    recall: async () => [],
    search: async () => [],
    listMemories: async () => [],
    guidelinesFor: async () => ({ docs: [], text: '' }),
  } as never);
  owner = await t.login('owner@example.com', 'Ola Owner');
  member = await t.login('jan@example.com', 'Jan Reviewer');
  const project = await api<{ project: { id: string; orgId: string } }>('POST', '/api/projects', owner.token, { name: 'Shop', settings: { repoPath: repo, defaultBranch: 'main' } });
  ({ id: projectId, orgId } = project.body.project);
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
  s.prompts.length = 0;
  remembered.length = 0;
});

describe('a question to the author of a change (PLQ-978)', () => {
  it('asks about the exact lines, read-only, and keeps the version and its decision as they were', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    const requestId = crypto.randomUUID();
    const asked = await api<{ runId: string }>('POST', url(review.id, 'questions'), owner.token, { version: 1, ...line('src/refund.ts'), body: 'Why is there no limit?', requestId });
    expect(asked.status).toBe(201);
    await finish(asked.body.runId);

    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain('export const refund = (order: string) => order;');
    expect(prompt).toContain('Why is there no limit?');
    expect(prompt).toContain('Support gives money back from an order.');
    expect(prompt).toContain('=== src/refund.ts (added)');
    const [run] = await t.db<{ actingUserId: string; context: Record<string, unknown>; mode: string }[]>`
      SELECT acting_user_id, context, runner_job->>'permissionMode' AS mode FROM agent_runs WHERE id = ${asked.body.runId}`;
    expect(run).toMatchObject({ actingUserId: owner.user.id, context: { readOnly: true, resumeRunId: review.versions[0]!.runId } });
    expect(run!.mode).toBe('read_only');

    const { questions } = await talkOf(review.id);
    expect(questions).toMatchObject([
      { runId: asked.body.runId, path: 'src/refund.ts', body: 'Why is there no limit?', status: 'succeeded', author: { name: 'Ola Owner' }, answer: expect.any(String) },
    ]);
    expect((await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, owner.token)).body.review).toMatchObject({ latestVersion: 1, status: 'pending' });

    const again = await api<{ runId: string }>('POST', url(review.id, 'questions'), owner.token, { version: 1, ...line('src/refund.ts'), body: 'Why is there no limit?', requestId });
    expect(again.body.runId).toBe(asked.body.runId);
    expect((await talkOf(review.id)).questions).toHaveLength(1);
  });

  it('refuses every tool that would need an approval, even for an agent with full access', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    const calls = JSON.stringify([{ tool: 'Bash', input: { command: 'rm -rf src' } }]);
    const { runId } = await t.services.agents.runAgent(review.agentId, { prompt: `calls:${calls}`, actingUserId: owner.user.id, context: { taskId: review.taskId!, projectId, readOnly: true } });
    await finish(runId);
    const run = await t.services.agents.getRun(runId);
    expect(run).toMatchObject({ status: 'succeeded', result: '[false]' });
    expect(await t.db`SELECT id FROM agent_approvals WHERE run_id = ${runId}`).toHaveLength(0);
  });

  it('does not accept lines outside the change, a script, or a person who cannot read the result (D11)', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    const ask = (token: string, over: object = {}) => api('POST', url(review.id, 'questions'), token, { version: 1, ...line('src/refund.ts'), body: 'Why?', requestId: crypto.randomUUID(), ...over });
    expect((await ask(owner.token, { start: 90, end: 90 })).status).toBe(400);
    expect((await ask(owner.token, { path: 'src/none.ts' })).status).toBe(400);
    expect((await ask(owner.token, { version: 2 })).status).toBe(404);
    expect((await ask((await t.auth.createApiToken(owner.user.id, 'script')).token)).status).toBe(403);
    expect((await ask(member.token)).status).toBe(404);
    expect((await api('GET', url(review.id, 'talk?version=1'), member.token)).status).toBe(404);
  });
});

describe('how the flow changes (PLQ-979, D230)', () => {
  const step = (title: string, state: 'new' | 'changed' | 'removed' | 'same', links: { path: string; line?: number }[] = []) => ({ title, state, links });
  const FLOWS = [
    {
      title: 'Refund',
      stages: [
        [step('Order page', 'same')],
        [step('Refund button', 'new', [{ path: './src/refund.ts', line: 1 }]), step('Limit', 'changed', [{ path: 'src/refund.ts', line: 900 }])],
        [step('Bank', 'changed', [{ path: 'src/bank.ts', line: 3 }])],
      ],
    },
  ];
  const describeFlow = async (runId: string) => {
    const [run] = await t.db<{ orgId: string }[]>`SELECT org_id FROM agent_runs WHERE id = ${runId}`;
    await recordFlow({ db: t.db } as unknown as ModuleContext, { runId, orgId: run!.orgId, flows: FLOWS });
  };

  it('shows what the author described, with links only to lines that are in the change', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    expect(await talkOf(review.id)).toMatchObject({ flow: null, flowAsked: null });
    await describeFlow(review.versions[0]!.runId);
    const { flow } = await talkOf(review.id);
    const [[page], [button, limit], [bank]] = flow!.flows[0]!.stages as [ReviewFlowStep[], ReviewFlowStep[], ReviewFlowStep[]];
    const inChange = { path: 'src/refund.ts', at: { side: 'new', line: 1 } };
    expect(page).toMatchObject({ state: 'same', links: [], withoutChangedCode: false });
    expect(button).toMatchObject({ state: 'new', links: [inChange], withoutChangedCode: false });
    expect(limit!.links, 'a line outside the change becomes the first changed one').toEqual([inChange]);
    expect(bank).toMatchObject({ state: 'changed', links: [], withoutChangedCode: true });
    expect((await api('GET', url(review.id, 'talk?version=1'), member.token)).status).toBe(404);
  });

  it('asks the author in a read-only run that adds no version, and a new version starts without a drawing', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    const body = { version: 1, requestId: crypto.randomUUID() };
    expect((await api('POST', url(review.id, 'flow'), member.token, body)).status).toBe(404);
    expect((await api('POST', url(review.id, 'flow'), (await t.auth.createApiToken(owner.user.id, 'script')).token, body)).status).toBe(403);
    const asked = await api<{ runId: string }>('POST', url(review.id, 'flow'), owner.token, body);
    expect(asked.status).toBe(201);
    expect((await api<{ runId: string }>('POST', url(review.id, 'flow'), owner.token, body)).body.runId).toBe(asked.body.runId);
    await finish(asked.body.runId);
    expect(fakeState().prompts.at(-1)).toContain('=== src/refund.ts (added)');
    expect((await t.services.agents.getRun(asked.body.runId))!.context).toMatchObject({ readOnly: true });
    expect(await talkOf(review.id)).toMatchObject({ flow: null, flowAsked: { runId: asked.body.runId, status: 'succeeded' } });
    await describeFlow(asked.body.runId);
    expect((await talkOf(review.id)).flow).toMatchObject({ runId: asked.body.runId, agentName: review.agentName });

    const revise = await api<{ runId: string }>('POST', url(review.id, 'revise'), owner.token, { version: 1, feedback: write('src/refund.ts', 'export const refund = 2;\n') });
    await finish(revise.body.runId);
    expect(await talkOf(review.id, 2)).toMatchObject({ flow: null, flowAsked: null });
  });
});

describe('a second opinion of another agent (PLQ-978)', () => {
  const opinion = async (review: ResultReview, agentId: string, answer: unknown) => {
    const asked = await api<{ runId: string }>('POST', url(review.id, 'opinions'), owner.token, { version: 1, agentId, requestId: crypto.randomUUID() });
    expect(asked.status).toBe(201);
    await finish(asked.body.runId);
    await t.db`UPDATE agent_runs SET result = ${`Done.\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``}, status = 'succeeded' WHERE id = ${asked.body.runId}`;
    return asked.body.runId;
  };

  it('can add key changes and reasons, never take one away, and an added reason needs a new check', async () => {
    const review = await resultOf(await createAgent('Author'), [REFUND, write('src/plain.ts', 'export const x = 1;\n'), write('src/other.ts', 'export const y = 1;\n')].join('\n'));
    const [byRules] = (await briefOf(review.id, 1)).keyChanges;
    await api('PUT', url(review.id, 'marks'), owner.token, { keyChangeId: byRules!.id, checked: true });
    const reviewer = await createAgent('Reviewer');

    await opinion(review, reviewer.id, { summary: 'Nothing to look at.', findings: [] });
    expect((await briefOf(review.id, 1)).keyChanges).toMatchObject([{ id: byRules!.id, reasons: ['money'], checked: true, notes: [] }]);

    const runId = await opinion(review, reviewer.id, {
      summary: 'Two things nobody asked for.',
      findings: [
        { kind: 'outside_requirements', file: 'src/refund.ts', line: 1, title: 'No limit', body: 'Nobody asked for it.' },
        { kind: 'outside_requirements', file: 'src/plain.ts', line: 1, title: 'A new constant', body: '' },
        { kind: 'risk', file: 'docs/none.md', title: 'No note for support', body: '' },
      ],
    });
    const { keyChanges, routine } = await briefOf(review.id, 1);
    expect(keyChanges.map((k) => [k.file.path, k.reasons, k.checked])).toEqual([
      ['src/plain.ts', ['outside_requirements'], false],
      ['src/refund.ts', ['outside_requirements', 'money'], false],
    ]);
    expect(keyChanges[1]!.notes).toMatchObject([{ runId, agentName: reviewer.name, title: 'No limit', line: 1 }]);
    expect(routine).toEqual([{ group: 'code', paths: ['src/other.ts'] }]);
    expect((await talkOf(review.id)).opinions.at(-1)).toMatchObject({ agentId: reviewer.id, summary: 'Two things nobody asked for.', added: 2, elsewhere: [{ title: 'No note for support' }] });
  });

  it('gives the other agent the request and the changes, without the work folder, and refuses the author itself', async () => {
    const author = await createAgent('Author');
    const review = await resultOf(author, REFUND);
    expect((await api('POST', url(review.id, 'opinions'), owner.token, { version: 1, agentId: author.id, requestId: crypto.randomUUID() })).status).toBe(400);
    const runId = await opinion(review, (await createAgent('Reviewer')).id, { findings: [] });
    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain('Support gives money back from an order.');
    expect(prompt).toContain('=== src/refund.ts (added)');
    const [run] = await t.db<{ context: Record<string, unknown>; job: Record<string, unknown> }[]>`SELECT context, runner_job AS job FROM agent_runs WHERE id = ${runId}`;
    expect(run!.context).toMatchObject({ readOnly: true, workspace: 'none' });
    expect(run!.context).not.toHaveProperty('resumeRunId');
    expect(run!.job).toMatchObject({ permissionMode: 'read_only', workspace: 'none' });
  });
});

describe('a rule after the second send back for the same reason (PLQ-978, D16)', () => {
  async function sendBack(review: ResultReview, version: number, path: string, next: string): Promise<void> {
    const { body } = await api<{ comment: { id: string } }>('POST', url(review.id, 'comments'), owner.token, { version, ...line(path), body: 'Not like this' });
    const revise = await api<{ runId: string }>('POST', url(review.id, 'revise'), owner.token, { version, feedback: next, commentIds: [body.comment.id] });
    expect(revise.status).toBe(201);
    await finish(revise.body.runId);
  }

  it('is offered only then, is saved as a lesson of the agent once, and is not offered again', async () => {
    const review = await resultOf(await createAgent('Author'), REFUND);
    expect((await briefOf(review.id, 1)).ruleProposal).toBeNull();
    await sendBack(review, 1, 'src/refund.ts', write('src/refund.ts', 'export const refund = (order: string) => order.trim();\n'));
    expect((await briefOf(review.id, 2)).ruleProposal).toBeNull();
    await sendBack(review, 2, 'src/refund.ts', write('src/refund.ts', 'export const refund = (order: string) => order.trim().slice(1);\n'));
    expect((await briefOf(review.id, 3)).ruleProposal).toEqual({ reason: 'money', times: 2 });

    const rule = (body: object) => api<{ saved: string | null }>('POST', url(review.id, 'rule'), owner.token, body);
    expect((await rule({ decision: 'save', reason: 'sign_in', text: 'x' })).status).toBe(404);
    expect((await rule({ decision: 'save', reason: 'money', text: 'Ask before you change payments.' })).body).toEqual({ saved: 'shared' });
    expect(remembered).toMatchObject([{ content: 'Ask before you change payments.', visibility: 'team', tags: ['lekcja', 'review'] }]);
    expect((await briefOf(review.id, 3)).ruleProposal).toBeNull();
    expect((await rule({ decision: 'dismiss', reason: 'money' })).status).toBe(404);
  });

  it('counts the same reason only: two different ones offer nothing', async () => {
    const review = await resultOf(await createAgent('Author'), [REFUND, write('src/login.ts', 'export const login = (password: string) => password;\n')].join('\n'));
    await sendBack(review, 1, 'src/refund.ts', write('src/refund.ts', 'export const refund = 1;\n'));
    await sendBack(review, 2, 'src/login.ts', write('src/login.ts', 'export const login = (password: string) => password.trim();\n'));
    expect((await briefOf(review.id, 3)).ruleProposal).toBeNull();
  });
});
