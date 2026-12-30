import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentsService, ChatService, HiveEventMap, Id, JsonObject, PostMessageInput, StartWorkflowRunInput, WorkflowsService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import { MAX_FEEDBACK_STARTS } from './loop-guard.ts';
import type { AutomationDef, AutomationRunRecord, IntegrationSummary } from './types.ts';

let t: TestApp;
let token: string;
let ownerId: Id;
let orgId: Id;
let projectId: Id;
const channelId = randomUUID();
const posted: string[] = [];
const workflowRuns = new Map<Id, { finishedAt: string | null; input: StartWorkflowRunInput }>();
const integrationEvents: HiveEventMap['integration.event'][] = [];

const REPO = { full_name: 'acme/web' };
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const inMinutes = (n: number) => minutesAgo(-n);

const github = { pulls: [] as unknown[], checkRuns: [] as unknown[], committedAt: minutesAgo(10) };

async function fakeGitHub(input: unknown): Promise<Response> {
  const path = new URL(String(input)).pathname;
  const body = path.endsWith('/pulls')
    ? github.pulls
    : path.endsWith('/check-runs')
      ? { check_runs: github.checkRuns }
      : path.endsWith('/status')
        ? { statuses: [] }
        : path.endsWith('/user')
          ? { login: 'hive-bot' }
          : { commit: { committer: { date: github.committedAt } } };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

const sha = (n: number) => String(n).repeat(40).slice(0, 40);
const pull = (number: number, head: string) => ({
  number,
  title: `PR ${number}`,
  body: '',
  html_url: `https://github.com/acme/web/pull/${number}`,
  state: 'open',
  user: { login: 'ala' },
  head: { ref: 'feat/x', sha: head, repo: REPO },
  base: { ref: 'main', sha: sha(9) },
});

async function api<T>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object): Promise<T> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json<T>();
}

async function deliver(event: string, body: JsonObject, secret = 'whsec') {
  const raw = JSON.stringify(body);
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  return t.app.inject({
    method: 'POST',
    url: `/api/plugins/github/webhook?org=${orgId}`,
    headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': signature },
    payload: raw,
  });
}

const workflowAction = { kind: 'run_workflow', workflowId: randomUUID() };
const messageAction = { kind: 'post_message', channelId, body: '{{pr.number}} {{checks.conclusion}} {{checks.failed.0.name}}' };

async function createAutomation(event: string, action: object, filter?: object): Promise<AutomationDef> {
  const trigger = { kind: 'webhook', source: 'github', event, ...(filter ? { filter } : {}) };
  return (await api<{ automation: AutomationDef }>('POST', '/api/automations', { name: event, trigger, actions: [action] })).automation;
}

async function runsOf(id: Id): Promise<AutomationRunRecord[]> {
  await automationsInternals(t.services.automations)!.engine.idle();
  return (await api<{ runs: AutomationRunRecord[] }>('GET', `/api/automations/${id}/runs`)).runs.reverse();
}

const outcome = (r: AutomationRunRecord) => (r.output && 'reason' in r.output ? r.output['reason'] : r.status);

function review(number: number, id: number, over: { login?: string; at?: string; state?: string } = {}): JsonObject {
  return {
    action: 'submitted',
    review: { id, state: over.state ?? 'changes_requested', body: 'fix', html_url: `https://github.com/r/${id}`, submitted_at: over.at ?? minutesAgo(1), user: { login: over.login ?? 'bob' } },
    pull_request: pull(number, sha(1)),
    repository: REPO,
  } as unknown as JsonObject;
}

const checksEvent = (number: number, head: string, committedAt: string): JsonObject => ({
  repo: 'acme/web',
  pr: { number, headSha: head },
  dedupeKey: `github:acme/web#${number}:checks:${head}:failure`,
  deliverOnce: true,
  feedback: { subject: `github:acme/web#${number}`, kind: 'commit', at: committedAt, byAgentAccount: false },
});
const emitChecks = (payload: JsonObject) => t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'github', event: 'checks.finished', payload });

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const login = await t.login('owner@example.com', 'Ola');
  token = login.token;
  ownerId = login.user.id;
  orgId = (await t.identity.listOrgs(ownerId))[0]!.id;
  t.services.provide('chat', {
    async postMessage(input: PostMessageInput) {
      posted.push(input.body);
      return { id: randomUUID() };
    },
    getChannel: async (id: string) => (id === channelId ? { id, orgId, kind: 'public' } : null),
    canRead: async () => true,
    canWrite: async () => true,
  } as unknown as ChatService);
  t.services.provide('workflows', {
    getDefinition: async (id: string) => ({ id, orgId, createdBy: ownerId }),
    getRun: async (id: Id) => workflowRuns.get(id) ?? null,
    async startRun(input: StartWorkflowRunInput) {
      const id = randomUUID();
      workflowRuns.set(id, { finishedAt: null, input });
      return { id, status: 'running' };
    },
  } as unknown as WorkflowsService);
  t.services.provide('agents', { getRun: async () => null } as unknown as AgentsService);
  t.bus.on('integration.event', (event) => void integrationEvents.push(event));
  projectId = (await api<{ project: { id: Id } }>('POST', '/api/projects', { name: 'Web' })).project.id;
  await api('PUT', '/api/automations/integrations/github', { enabled: true, settings: { token: 'ghp_test', webhookSecret: 'whsec', repos: [{ projectId, repo: 'acme/web' }] } });
  vi.stubGlobal('fetch', fakeGitHub);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.close();
});

beforeEach(() => {
  posted.length = 0;
  workflowRuns.clear();
  integrationEvents.length = 0;
});

afterEach(async () => {
  await t.db`UPDATE automations SET enabled = false`;
});

describe('GitHub feedback triggers', () => {
  it('starts once for a commit and a conclusion, from a signed webhook to the action', { timeout: 20_000 }, async () => {
    const failures = await createAutomation('checks.finished', messageAction, { repo: 'acme/web', 'pr.base': 'main', 'checks.conclusion': 'failure' });
    const successes = await createAutomation('checks.finished', messageAction, { 'checks.conclusion': 'success' });
    const anyPullRequest = await createAutomation('pull_request.*', messageAction);
    github.pulls = [pull(1, sha(1))];
    github.checkRuns = [{ name: 'lint', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/run/1' }];
    const suite = (id: number): JsonObject => ({ action: 'completed', check_suite: { id, head_sha: sha(1) }, repository: REPO });

    expect((await deliver('check_suite', suite(1), 'wrong')).statusCode).toBe(401);
    expect((await deliver('check_suite', suite(1))).statusCode).toBe(202);
    await vi.waitFor(() => expect(integrationEvents).toHaveLength(1), { timeout: 8000 });
    expect(integrationEvents[0]).toMatchObject({ app: 'github', event: 'checks.finished', payload: { projectId, checks: { failed: [{ name: 'lint', url: 'https://github.com/run/1' }] } } });
    expect((await deliver('check_suite', suite(1))).json()).toMatchObject({ duplicate: true });
    expect((await deliver('check_suite', suite(2))).statusCode).toBe(202);
    await vi.waitFor(() => expect(integrationEvents).toHaveLength(2), { timeout: 8000 });

    const runs = await runsOf(failures.id);
    expect(runs.map((r) => r.status)).toEqual(['succeeded']);
    expect(runs[0]).toMatchObject({ provenance: { kind: 'webhook', onBehalfOfOwner: false } });
    expect(posted).toEqual(['1 failure lint']);
    expect(await runsOf(successes.id)).toEqual([]);
    expect(await runsOf(anyPullRequest.id)).toEqual([]);
  });

  it('does not start again after a run that failed or found nothing to do', async () => {
    const automation = await createAutomation('checks.finished', { ...messageAction, body: '{{missing}}' });
    const payload = checksEvent(2, sha(2), minutesAgo(5));
    await emitChecks(payload);
    await emitChecks(payload);
    expect((await runsOf(automation.id)).map((r) => r.status)).toEqual(['no_changes']);
  });

  it('starts once for a review and starts nothing for an automation that is off', async () => {
    const automation = await createAutomation('review.submitted', workflowAction, { 'review.state': 'changes_requested' });
    await deliver('pull_request_review', review(3, 30));
    await deliver('pull_request_review', { ...review(3, 30), sender: { login: 'again' } });
    await deliver('pull_request_review', review(3, 31, { state: 'approved' }));
    expect(await runsOf(automation.id)).toHaveLength(1);
    expect([...workflowRuns.values()][0]!.input).toMatchObject({ startedBy: { kind: 'user', id: ownerId }, provenance: { onBehalfOfOwner: false } });

    await t.db`UPDATE automations SET enabled = false`;
    await deliver('pull_request_review', review(3, 32));
    expect(await runsOf(automation.id)).toHaveLength(1);
  });
});

describe('loop guard', () => {
  it('skips the checks of commits made while its workflow worked, and starts for a later push', async () => {
    const automation = await createAutomation('checks.finished', workflowAction);
    await emitChecks(checksEvent(4, sha(1), minutesAgo(5)));
    await runsOf(automation.id);
    await emitChecks(checksEvent(4, sha(2), new Date().toISOString()));
    const [workflowRun] = workflowRuns.values();
    workflowRun!.finishedAt = inMinutes(10);
    await emitChecks(checksEvent(4, sha(3), inMinutes(9)));
    await emitChecks(checksEvent(4, sha(4), inMinutes(20)));
    expect((await runsOf(automation.id)).map(outcome)).toEqual(['succeeded', 'own_effect', 'own_effect', 'succeeded']);
  });

  it('covers the work of another automation on the same pull request, not on another one', async () => {
    const reviews = await createAutomation('review.submitted', workflowAction);
    const checks = await createAutomation('checks.finished', workflowAction);
    await deliver('pull_request_review', review(5, 50));
    await runsOf(reviews.id);
    await emitChecks(checksEvent(5, sha(1), new Date().toISOString()));
    await emitChecks(checksEvent(6, sha(1), new Date().toISOString()));
    expect((await runsOf(checks.id)).map(outcome)).toEqual(['own_effect', 'succeeded']);
  });

  it('skips a review by the account the agent may use while the work goes on, but not by another person', async () => {
    const automation = await createAutomation('review.submitted', workflowAction);
    await deliver('pull_request_review', review(7, 70));
    await runsOf(automation.id);
    await deliver('pull_request_review', review(7, 71, { login: 'ala', at: inMinutes(1) }));
    await deliver('pull_request_review', review(7, 72, { login: 'hive-bot', at: inMinutes(1) }));
    await deliver('pull_request_review', review(7, 73, { login: 'carol', at: inMinutes(1) }));
    expect((await runsOf(automation.id)).map(outcome)).toEqual(['succeeded', 'own_effect', 'own_effect', 'succeeded']);
  });

  it('stops after a fixed number of starts for one pull request, and never limits a plain message', async () => {
    const acting = await createAutomation('review.submitted', workflowAction);
    const message = await createAutomation('review.submitted', messageAction);
    for (let i = 0; i <= MAX_FEEDBACK_STARTS; i++) await deliver('pull_request_review', review(8, 80 + i));
    const outcomes = (await runsOf(acting.id)).map(outcome);
    expect(outcomes).toEqual([...Array.from({ length: MAX_FEEDBACK_STARTS }, () => 'succeeded'), 'feedback_limit']);
    expect((await runsOf(message.id)).map(outcome)).toEqual(Array.from({ length: MAX_FEEDBACK_STARTS + 1 }, () => 'succeeded'));
  });
});

describe('what a trigger is missing', () => {
  it('is part of the integration status', async () => {
    await deliver('ping', { hook: { events: ['pull_request', 'pull_request_review'] } });
    const { integrations } = await api<{ integrations: IntegrationSummary[] }>('GET', '/api/automations/integrations');
    const problems = integrations.find((i) => i.slug === 'github')!.delivery.problems!;
    expect(problems).toContainEqual({ kind: 'webhook_event', name: 'Pushes', triggers: ['merge_conflict.found'], confirmed: true });
    expect(problems.map((p) => p.name)).not.toContain('Pull request reviews');
  });
});
