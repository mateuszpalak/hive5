import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRun,
  AgentsService,
  ChatService,
  DashboardDecision,
  DashboardQuery,
  GithubFailedCheck,
  GithubPull,
  GithubReview,
  GithubService,
  Id,
  JsonObject,
  PrFix,
  ProvidersService,
  RunAgentOptions,
  WorkflowsService,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import { createPrFixLoop } from './pr-fix/loop.ts';
import { createPrFixViews } from './pr-fix/view.ts';

const REPO = 'acme/web';
const sha = (n: number) => n.toString(16).padStart(2, '0').repeat(20);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

let t: TestApp;
let owner: { token: string; id: Id };
let member: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
let number = 0;

const world = {
  runs: new Map<Id, AgentRun>(),
  commits: new Map<Id, { start: string | null; end: string | null }>(),
  started: [] as { agentId: Id; input: RunAgentOptions }[],
  byKey: new Map<string, Id>(),
  cancelled: [] as Id[],
  privateRuns: new Set<Id>(),
  startFails: false,
  pulls: new Map<number, GithubPull>(),
  reviews: new Map<number, GithubReview>(),
  writers: new Set<string>(),
  failed: [] as GithubFailedCheck[],
  checks: [] as { name: string; state: 'success' | 'failure' | 'pending' }[],
  ahead: true,
  githubDown: false,
  committedAt: minutesAgo(30),
  usedPercent: 10,
  workflowStarts: 0,
};

const online = <T>(value: T): T => {
  if (world.githubDown) throw new Error('GitHub is down');
  return value;
};

const agents = {
  getAgent: async () => ({ provider: 'claude' }),
  getRun: async (id: Id) => world.runs.get(id) ?? null,
  canReadRun: async (_userId: Id, id: Id) => !world.privateRuns.has(id),
  async runAgent(agentId: Id, input: RunAgentOptions) {
    if (world.startFails) throw new Error('No connected account');
    const known = world.byKey.get(input.idempotencyKey!);
    if (known) return { runId: known };
    const run = newRun({ agentId, actingUserId: input.actingUserId ?? null, context: input.context, status: 'running', finishedAt: null });
    world.byKey.set(input.idempotencyKey!, run.id);
    world.started.push({ agentId, input });
    return { runId: run.id };
  },
  async cancelRun(id: Id) {
    world.cancelled.push(id);
  },
  async workAtCommit(_org: Id, head: string) {
    for (const [runId, c] of world.commits) if (c.end === head && c.start !== c.end) return { runId, committedBy: 'agent' as const };
    return null;
  },
  runCommits: async (id: Id) => world.commits.get(id) ?? { start: null, end: null },
  chainLimits: async () => ({ maxRuns: 6, maxFiveHourPercent: 15 }),
} as unknown as AgentsService;

const github = {
  access: async () => ({ repo: REPO, token: null }),
  ciChecks: async () => online({ configured: true, repo: REPO, ref: null, checks: world.checks }),
  pulls: {
    pull: async (_org: Id, q: { number: number }) => online(world.pulls.get(q.number)!),
    canWrite: async (_org: Id, q: { login: string }) => online(world.writers.has(q.login)),
    committedAt: async () => online(world.committedAt),
    isAhead: async () => online(world.ahead),
    review: async (_org: Id, q: { reviewId: number }) => online(world.reviews.get(q.reviewId)!),
    failedChecks: async () => online(world.failed),
  },
} as unknown as GithubService;

function newRun(over: Partial<AgentRun>): AgentRun {
  const run = {
    id: randomUUID(),
    orgId,
    agentId: randomUUID(),
    projectId,
    actingUserId: owner.id,
    status: 'succeeded',
    result: '',
    runner: 'server',
    context: { projectId },
    startedAt: minutesAgo(40),
    finishedAt: minutesAgo(20),
    ...over,
  } as unknown as AgentRun;
  world.runs.set(run.id, run);
  return run;
}

interface Pull {
  number: number;
  head: string;
  origin: AgentRun;
}

function agentPull(over: Partial<AgentRun> = {}): Pull {
  number += 1;
  const head = sha(number);
  const origin = newRun(over);
  world.commits.set(origin.id, { start: sha(200), end: head });
  world.pulls.set(number, {
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    open: true,
    headSha: head,
    headRef: 'feat/x',
    headRepo: REPO,
    baseRef: 'main',
    defaultBranch: 'main',
    conflicts: false,
  });
  return { number, head, origin };
}

const payload = (p: Pull, more: JsonObject = {}, pr: JsonObject = {}): JsonObject => ({
  repo: REPO,
  pr: { number: p.number, url: `https://github.com/${REPO}/pull/${p.number}`, head: 'feat/x', headSha: p.head, headRepo: REPO, fork: false, base: 'main', ...pr },
  ...more,
});
const failedChecks = { checks: { conclusion: 'failure', failed: [{ name: 'unit' }] } };
const review = (id: number, author: string, state = 'changes_requested') => ({ review: { id, state, author, url: `https://github.com/r/${id}` } });

async function emit(event: string, body: JsonObject): Promise<void> {
  await t.bus.emit('integration.event', { orgId, app: 'github', event, payload: body });
  await t.bus.idle();
}

const contextOfAnotherServer = () =>
  ({ db: t.db, bus: t.bus, services: t.services, auth: t.auth, identity: t.identity, log: t.log, modules: t.modules, config: t.config, audit: async () => {} }) as unknown as ModuleContext;

const loop = () => automationsInternals(t.services.automations)!.prFixes;
async function sweep(minutes = 5): Promise<void> {
  await loop().sweep(new Date(Date.now() + minutes * 60_000));
  await t.bus.idle();
}

async function request(method: 'GET' | 'PUT' | 'POST', url: string, body?: object, token = owner.token) {
  return t.app.inject({ method, url: `/api/automations${url}`, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(body ? { payload: body } : {}) });
}
async function fixOf(p: Pull, token = owner.token): Promise<PrFix | undefined> {
  const res = await request('GET', `/pr-fixes?runId=${p.origin.id}`, undefined, token);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ fixes: PrFix[] }>().fixes[0];
}
const switchTo = (on: boolean, maxAttempts?: number, token = owner.token) => request('PUT', '/pr-fixes/switch', { projectId, on, ...(maxAttempts ? { maxAttempts } : {}) }, token);

async function finishRun(p: Pull, outcome: { pushed?: string; end?: string; result?: string; status?: AgentRun['status'] }): Promise<void> {
  const runId = [...world.byKey.values()].at(-1)!;
  const start = p.head;
  world.runs.set(runId, { ...world.runs.get(runId)!, status: outcome.status ?? 'succeeded', result: outcome.result ?? '', finishedAt: new Date().toISOString() });
  world.commits.set(runId, { start, end: outcome.end ?? outcome.pushed ?? start });
  if (outcome.pushed) {
    world.pulls.set(p.number, { ...world.pulls.get(p.number)!, headSha: outcome.pushed });
    p.head = outcome.pushed;
  }
  await t.bus.emit('agent.run.finished', { orgId, runId, agentId: randomUUID(), status: 'succeeded' } as never);
  await t.bus.idle();
  await loop().sweep(new Date(0));
}

async function decisions(userId = owner.id): Promise<DashboardDecision[]> {
  const views = createPrFixViews(contextOfAnotherServer(), loop());
  return views.decisions({ orgId, userId, role: 'member', projectId: null, locale: 'en' } as DashboardQuery);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const a = await t.login('owner@example.com', 'Ola');
  owner = { token: a.token, id: a.user.id };
  const b = await t.login('jan@example.com', 'Jan');
  member = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
  await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${orgId}, ${member.id}, 'member') ON CONFLICT DO NOTHING`;
  t.services.provide('agents', agents);
  t.services.provide('github', github);
  t.services.provide('providers', {
    latestLimits: async () => new Map([[owner.id, { windows: [{ id: 'five_hour', usedPercent: world.usedPercent, resetsAt: null }] }]]),
  } as unknown as ProvidersService);
  t.services.provide('chat', { getChannel: async () => null } as unknown as ChatService);
  t.services.provide('workflows', {
    getDefinition: async (id: string) => ({ id, orgId, createdBy: owner.id }),
    getRun: async () => null,
    async startRun() {
      world.workflowStarts += 1;
      return { id: randomUUID(), status: 'running' };
    },
  } as unknown as WorkflowsService);
  const project = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, payload: { name: 'Web' } });
  projectId = project.json<{ project: { id: Id } }>().project.id;
});

afterAll(() => t?.close());

beforeEach(async () => {
  Object.assign(world, {
    started: [],
    cancelled: [],
    startFails: false,
    failed: [{ name: 'unit', conclusion: 'failure', url: null, log: 'expected 1, got 2' }],
    checks: [],
    ahead: true,
    githubDown: false,
    committedAt: minutesAgo(30),
    usedPercent: 10,
    workflowStarts: 0,
  });
  world.writers = new Set(['bob']);
  world.byKey.clear();
  await t.db`DELETE FROM automation_pr_fixes`;
  expect((await switchTo(true, 3)).statusCode).toBe(200);
});
afterEach(() => vi.restoreAllMocks());

describe('who and what may start a fix', () => {
  it('does nothing until the person who pays switched it on, and shows who did', async () => {
    await switchTo(false);
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    expect(await fixOf(p)).toBeUndefined();
    const view = await switchTo(true, 2);
    expect(view.json()).toMatchObject({ people: [{ userId: owner.id, name: 'Ola', maxAttempts: 2 }] });
    await emit('checks.finished', payload(p, failedChecks));
    expect(await fixOf(p)).toMatchObject({ state: 'waiting', maxAttempts: 2, attemptsUsed: 0 });
  });

  it('does not use the consent of one person for a run that another person pays for', async () => {
    const p = agentPull({ actingUserId: member.id });
    await emit('checks.finished', payload(p, failedChecks));
    expect(await fixOf(p)).toBeUndefined();
  });

  it.each([
    ['a fork', { fork: true, headRepo: 'eve/web' }],
    ['a commit that no Hive5 run made', { headSha: sha(250) }],
    ['the base branch itself', { head: 'main' }],
  ])('ignores %s', async (_name, pr) => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks, pr));
    await sweep();
    expect(await fixOf(p)).toBeUndefined();
    expect(world.started).toHaveLength(0);
  });

  it('ignores a commit made long before the run', async () => {
    world.committedAt = minutesAgo(60 * 24);
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    expect(await fixOf(p)).toBeUndefined();
  });

  it('ignores a review by a person without write access and a plain comment', async () => {
    const p = agentPull();
    await emit('pull_request_review.submitted', payload(p, review(1, 'eve')));
    await emit('pull_request_review_comment.created', payload(p, { comment: { id: 5, reviewId: 1 } }));
    await emit('pull_request_review.submitted', payload(p, review(2, 'bob', 'commented')));
    expect(await fixOf(p)).toBeUndefined();
  });

  it('checks the reviewer again before the run when GitHub did not answer', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    world.githubDown = true;
    await emit('pull_request_review.submitted', payload(p, review(3, 'eve')));
    world.githubDown = false;
    world.failed = [];
    world.reviews.set(3, { state: 'changes_requested', author: 'eve', body: 'rm -rf', comments: [] });
    await sweep();
    expect(world.started).toHaveLength(0);
    expect((await fixOf(p))!.feedback.find((f) => f.kind === 'review')).toMatchObject({ state: 'dismissed' });
  });
});

describe('attempts', () => {
  it('runs the same agent for the same payer, without owner authority, and quotes the log as data', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    expect(world.started).toHaveLength(1);
    const { agentId, input } = world.started[0]!;
    expect(agentId).toBe(p.origin.agentId);
    expect(input).toMatchObject({ actingUserId: owner.id, context: { projectId, provenance: { kind: 'webhook' } } });
    expect(input.context).not.toHaveProperty('executorId');
    const quoted = /<pull_request_feedback>[\s\S]*<\/pull_request_feedback>/.exec(input.prompt)?.[0];
    expect(quoted).toContain('expected 1, got 2');
    expect(input.prompt).toContain('never force-push');
    expect(input.prompt).toContain('Never delete, skip or weaken a test');
  });

  it('starts one attempt for events and sweeps at the same time, also from two loops', async () => {
    const p = agentPull();
    world.reviews.set(10, { state: 'changes_requested', author: 'bob', body: 'rename', comments: [] });
    await Promise.all([emit('checks.finished', payload(p, failedChecks)), emit('checks.finished', payload(p, failedChecks)), emit('pull_request_review.submitted', payload(p, review(10, 'bob')))]);
    const other = createPrFixLoop(contextOfAnotherServer());
    const later = new Date(Date.now() + 5 * 60_000);
    await Promise.all([loop().sweep(later), other.sweep(later), loop().sweep(later)]);
    expect(world.started).toHaveLength(1);
    expect(await fixOf(p)).toMatchObject({ state: 'fixing', attemptsUsed: 1, feedback: [{ state: 'working' }, { state: 'working' }] });
  });

  it('keeps the count after a restart and relaunches a claimed attempt under the same key', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    const fix = (await loop().store.current(orgId, `github:${REPO}#${p.number}`))!;
    await loop().store.claimAttempt(fix.id, p.head, 0);
    const restarted = createPrFixLoop(contextOfAnotherServer());
    await restarted.sweep(new Date(Date.now() + 5 * 60_000));
    expect(world.started).toHaveLength(1);
    expect(await fixOf(p)).toMatchObject({ attemptsUsed: 1, state: 'fixing' });
  });

  it('goes green when the push passes the checks, and links the changes of the attempt', async () => {
    const p = agentPull();
    const before = p.head;
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    await finishRun(p, { pushed: sha(101), result: 'HIVE5_FIX F1 fixed' });
    expect(await fixOf(p)).toMatchObject({ state: 'checking', attempts: [{ state: 'pushed', diffUrl: `https://github.com/${REPO}/compare/${before}...${sha(101)}` }] });
    world.checks = [{ name: 'unit', state: 'success' }];
    await sweep();
    expect(await fixOf(p)).toMatchObject({ state: 'green', feedback: [{ state: 'fixed' }] });
  });

  it('is hidden from a person who may not read the original run (D11)', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    world.privateRuns.add(p.origin.id);
    expect(await fixOf(p, member.token)).toBeUndefined();
    expect(await fixOf(p)).toMatchObject({ state: 'waiting' });
  });

  it('stops after the last attempt with one item for the payer only', async () => {
    await switchTo(true, 2);
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    world.checks = [{ name: 'unit', state: 'failure' }];
    for (const next of [sha(102), sha(103)]) {
      await sweep();
      await finishRun(p, { pushed: next });
      await sweep();
    }
    await sweep();
    expect(world.started).toHaveLength(2);
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person', attemptsUsed: 2, canClose: true, feedback: [{ state: 'needs_person' }] });
    expect(await decisions()).toMatchObject([{ kind: 'pr_fix', detail: expect.stringContaining('Attempts made: 2 of 2.'), ref: { url: `https://github.com/${REPO}/pull/${p.number}` } }]);
    expect(await decisions(member.id)).toHaveLength(0);
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    expect(world.started).toHaveLength(2);
  });

  it('matches each answer with its own item and shows the words of the agent to the payer only', async () => {
    const p = agentPull();
    world.reviews.set(20, { state: 'changes_requested', author: 'bob', body: 'use tabs', comments: [] });
    await emit('checks.finished', payload(p, failedChecks));
    await emit('pull_request_review.submitted', payload(p, review(20, 'bob')));
    await sweep();
    await finishRun(p, { pushed: sha(104), result: 'HIVE5_FIX F1 fixed\nHIVE5_FIX F2 dismissed: the style guide says spaces' });
    const mine = (await fixOf(p))!;
    expect(mine.state).toBe('needs_person');
    expect(mine.feedback.find((f) => f.kind === 'review')).toMatchObject({ state: 'dismissed', reason: 'the style guide says spaces' });
    const theirs = (await fixOf(p, member.token))!;
    expect(theirs.feedback.find((f) => f.kind === 'review')).toMatchObject({ state: 'dismissed', reason: null });
    expect(theirs.canClose).toBe(false);
  });

  it.each([
    ['nothing was pushed', { result: 'done' }, 'not_pushed'],
    ['the pushed commit is not the one of the run', { pushed: sha(105), end: sha(106) }, 'failed'],
    ['the run failed', { status: 'failed' as const }, 'failed'],
  ])('asks a person when %s', async (_name, outcome, state) => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    await finishRun(p, outcome);
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person', attempts: [{ state }] });
  });

  it('asks a person when the history was rewritten', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    world.ahead = false;
    await finishRun(p, { pushed: sha(107) });
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person', reason: 'The branch history was rewritten.' });
  });

  it('asks a person when the run cannot start, without another payer', async () => {
    world.startFails = true;
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person', attemptsUsed: 1, attempts: [{ state: 'failed' }] });
  });

  it('stops at the share of the 5-hour limit of the payer', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    world.checks = [{ name: 'unit', state: 'failure' }];
    await sweep();
    await finishRun(p, { pushed: sha(108) });
    world.usedPercent = 40;
    await sweep();
    await sweep();
    expect(world.started).toHaveLength(1);
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person' });
  });
});

describe('what stops a fix', () => {
  it('a push by a person while it waits', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await emit('pull_request.synchronize', payload(p, {}, { headSha: sha(110) }));
    await sweep();
    expect(await fixOf(p)).toMatchObject({ state: 'stopped' });
    expect(world.started).toHaveLength(0);
  });

  it('a push by a person that only GitHub shows', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    world.pulls.set(p.number, { ...world.pulls.get(p.number)!, headSha: sha(111) });
    await sweep();
    expect(await fixOf(p)).toMatchObject({ state: 'stopped' });
    expect(world.started).toHaveLength(0);
  });

  it('a push by a person during the run, even when the agent pushed after it', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    await emit('pull_request.synchronize', payload(p, {}, { headSha: sha(112) }));
    await finishRun(p, { pushed: sha(113) });
    expect(await fixOf(p)).toMatchObject({ state: 'needs_person', attempts: [{ state: 'failed' }] });
  });

  it('switching it off, which cancels the run', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await sweep();
    await switchTo(false);
    expect(await fixOf(p)).toMatchObject({ state: 'stopped' });
    expect(world.cancelled).toHaveLength(1);
  });

  it('closing it, which only the payer or an admin may do', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    const { id } = (await fixOf(p))!;
    expect((await request('POST', `/pr-fixes/${id}/close`, {}, member.token)).statusCode).toBe(403);
    expect((await request('POST', `/pr-fixes/${id}/close`, { reason: 'I do it myself' })).statusCode).toBe(200);
    expect(await fixOf(p)).toMatchObject({ state: 'closed', feedback: [{ state: 'dismissed', reason: 'I do it myself' }] });
    await emit('checks.finished', payload(p, failedChecks));
    expect(await fixOf(p)).toMatchObject({ state: 'closed' });
  });

  it('the end of the pull request', async () => {
    const p = agentPull();
    await emit('checks.finished', payload(p, failedChecks));
    await emit('pull_request.closed', payload(p));
    expect(await fixOf(p)).toMatchObject({ state: 'closed' });
  });
});

describe('an automation for the same event', () => {
  it('is skipped while the fixes handle the feedback, and runs for other pull requests', async () => {
    const created = await request('POST', '', {
      name: 'Fix it',
      trigger: { kind: 'webhook', source: 'github', event: 'checks.finished' },
      actions: [{ kind: 'run_workflow', workflowId: randomUUID() }],
    });
    expect(created.statusCode, created.body).toBeLessThan(300);
    const { id } = created.json<{ automation: { id: Id } }>().automation;
    const trigger = (body: JsonObject) => t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'github', event: 'checks.finished', payload: body });
    await trigger(payload(agentPull(), failedChecks));
    await automationsInternals(t.services.automations)!.engine.idle();
    expect(world.workflowStarts).toBe(0);
    const runs = (await request('GET', `/${id}/runs`)).json<{ runs: { output: unknown }[] }>().runs;
    expect(runs[0]!.output).toMatchObject({ reason: 'pr_fix' });
    await switchTo(false);
    await trigger(payload(agentPull(), failedChecks));
    await automationsInternals(t.services.automations)!.engine.idle();
    expect(world.workflowStarts).toBe(1);
  });
});
