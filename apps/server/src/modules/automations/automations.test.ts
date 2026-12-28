import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Agent,
  AgentRunResult,
  AgentsService,
  ChatService,
  CreateTaskInput,
  HiveNotification,
  Message,
  PostMessageInput,
  RunAgentOptions,
  StartWorkflowRunInput,
  Task,
  TasksService,
  WorkflowRun,
  WorkflowsService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef, AutomationRunRecord, IntegrationSummary } from './types.ts';

let t: TestApp;
let owner: { token: string; id: string };
let member: { token: string; id: string };
let orgId: string;
let projectId: string;
const agentId = randomUUID();
const workflowId = randomUUID();
const channelId = randomUUID();
const dmChannelId = randomUUID();
const directChannels: { orgId: string; members: { kind: string; id: string }[]; createdBy?: string }[] = [];

const createdTasks: CreateTaskInput[] = [];
const startedWorkflows: StartWorkflowRunInput[] = [];
const posted: { channelId: string; body: string; author: unknown }[] = [];
let agentAnswer: () => Promise<AgentRunResult> = async () => ({ runId: randomUUID(), status: 'succeeded', result: 'Report: 2 new PRs', error: null });
const agentPrompts: string[] = [];
const agentContexts: RunAgentOptions['context'][] = [];
let outsiderOfChannel = '';

function fakeTask(input: CreateTaskInput): Task {
  return {
    id: randomUUID(),
    orgId: input.orgId,
    projectId: input.projectId,
    boardId: input.boardId ?? 'b',
    repoId: input.repoId ?? null,
    number: createdTasks.length,
    title: input.title,
    description: input.description ?? '',
    status: 'todo',
    priority: input.priority ?? 'none',
    assignee: null,
    labels: input.labels ?? [],
    source: input.source ?? { kind: 'hive' },
    context: input.context ?? {},
    links: input.links ?? [],
    position: 0,
    createdBy: { kind: 'system' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    dueAt: null,
  };
}

function installFakes(app: TestApp): void {
  const tasks = {
    async createTask(input: CreateTaskInput) {
      createdTasks.push(input);
      const task = fakeTask(input);
      await app.bus.emit('task.created', { task });
      return task;
    },
    async updateTask() {
      throw new Error('not in the test');
    },
    async getTask() {
      return null;
    },
  };
  const workflows = {
    getDefinition: async (id: string) => ({ id, orgId, createdBy: owner.id }),
    async startRun(input: StartWorkflowRunInput) {
      startedWorkflows.push(input);
      return {
        id: randomUUID(),
        workflowId: input.workflowId,
        workflowVersion: 1,
        orgId: input.orgId,
        projectId: input.projectId ?? null,
        taskId: input.taskId ?? null,
        status: 'running',
        context: input.context ?? {},
        startedBy: input.startedBy,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        steps: [],
      } satisfies WorkflowRun;
    },
    async approveGate() {
      throw new Error('not in the test');
    },
    async getRun() {
      return null;
    },
  };
  const chat = {
    async postMessage(input: PostMessageInput) {
      posted.push({ channelId: input.channelId, body: input.body, author: input.author });
      return {
        id: randomUUID(),
        channelId: input.channelId,
        threadId: null,
        author: input.author,
        body: input.body,
        mentions: [],
        reactions: [],
        attachments: [],
        replyCount: 0,
        metadata: input.metadata ?? {},
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
      } satisfies Message;
    },
    async getThreadTranscript() {
      throw new Error('not in the test');
    },
    async getChannelUserIds() {
      return [];
    },
    async ensureDirectChannel(input: (typeof directChannels)[number]) {
      directChannels.push(input);
      return { channelId: dmChannelId };
    },
    async getChannel(id: string) {
      return id === channelId ? { id, orgId } : null;
    },
    async canRead() {
      return true;
    },
    async canWrite(userId: string) {
      return userId !== outsiderOfChannel;
    },
  };
  const agent = (): Agent => ({
    id: agentId,
    orgId,
    slug: 'digest',
    name: 'Digest',
    avatar: null,
    role: 'Raporty',
    description: '',
    persona: '',
    instructions: '',
    model: 'sonnet',
    provider: 'claude',
    skills: [],
    apps: [],
    permissions: 'read_only',
    knowledgeScope: { kind: 'org' },
    authorId: null,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const agents = {
    async runAgent(id: string, opts: RunAgentOptions) {
      agentPrompts.push(opts.prompt);
      agentContexts.push(opts.context);
      const done = agentAnswer();
      return { runId: randomUUID(), agentId: id, events: (async function* () {})(), onEvent: () => () => {}, done, cancel: async () => {} };
    },
    async getAgent(id: string) {
      return id === agentId ? agent() : null;
    },
    async getAgentBySlug(_org: string, slug: string) {
      return slug === 'digest' ? agent() : null;
    },
    async listAgents() {
      return [agent()];
    },
    async getRun() {
      return null;
    },
  };
  app.services.provide('tasks', tasks as unknown as TasksService);
  app.services.provide('chatTasks', tasks as unknown as TasksService);
  app.services.provide('agentTasks', tasks as unknown as TasksService);
  app.services.provide('workflows', workflows as unknown as WorkflowsService);
  app.services.provide('chatWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('agentWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('taskWorkflows', workflows as unknown as WorkflowsService);
  app.services.provide('chat', chat as unknown as ChatService);
  app.services.provide('agents', agents as unknown as AgentsService);
  app.services.provide('chatAgents', agents as unknown as AgentsService);
}

const engine = () => automationsInternals(t.services.automations)!.engine;

async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAutomation(body: unknown, token = owner.token): Promise<AutomationDef> {
  const res = await api<{ automation: AutomationDef; error?: unknown }>('POST', '/api/automations', token, body);
  if (res.status !== 201) throw new Error(`create failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.automation;
}

async function runsOf(id: string): Promise<AutomationRunRecord[]> {
  await engine().idle();
  await t.bus.idle();
  return (await api<{ runs: AutomationRunRecord[] }>('GET', `/api/automations/${id}/runs`, owner.token)).body.runs;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations', 'integrations-github', 'integrations-sentry'] });
  const a = await t.login('owner@example.com', 'Ola');
  const b = await t.login('member@example.com', 'Marek');
  owner = { token: a.token, id: a.user.id };
  member = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
  installFakes(t);
  const runners = new FakeRunners();
  runners.add(owner.id, orgId);
  t.services.provide('runners', runners.service());
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { ...t.bearer(owner.token), 'x-hive-org': orgId },
    payload: { name: 'Backend', settings: { githubRepo: 'acme/backend' } },
  });
  projectId = res.json<{ project: { id: string } }>().project.id;
});

afterAll(() => t?.close());

beforeEach(() => {
  createdTasks.length = 0;
  startedWorkflows.length = 0;
  posted.length = 0;
  directChannels.length = 0;
  agentPrompts.length = 0;
  agentContexts.length = 0;
  agentAnswer = async () => ({ runId: randomUUID(), status: 'succeeded', result: 'Report: 2 new PRs', error: null });
});

describe('automations CRUD', () => {
  it('creates, lists, updates and deletes with validation and permissions', async () => {
    const bad = await api<{ error: { code: string } }>('POST', '/api/automations', owner.token, { name: '', trigger: { kind: 'schedule', cron: 'zzz' }, actions: [] });
    expect(bad.status).toBe(400);

    const a = await createAutomation({
      name: 'Codzienny digest',
      trigger: { kind: 'schedule', preset: { type: 'weekdays', time: '09:00' } },
      actions: [{ kind: 'run_agent', agentId, instruction: 'Sum up the day', postToChannelId: channelId }],
    });
    expect(a.trigger).toMatchObject({ kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'Europe/Warsaw' });
    expect(a.ownerId).toBe(owner.id);
    expect(a.nextRunAt).toBeTruthy();

    const list = await api<{ automations: AutomationDef[] }>('GET', '/api/automations', member.token);
    expect(list.body.automations.map((x) => x.id)).toContain(a.id);

    expect((await api('PATCH', `/api/automations/${a.id}`, member.token, { enabled: false })).status).toBe(403);
    expect(
      (
        await api('POST', '/api/automations', member.token, {
          name: 'x',
          ownerId: owner.id,
          trigger: { kind: 'event', event: 'task.created' },
          actions: [{ kind: 'post_message', channelId, body: 'x' }],
        })
      ).status,
    ).toBe(403);

    const patched = await api<{ automation: AutomationDef }>('PATCH', `/api/automations/${a.id}`, owner.token, { enabled: false, name: 'Digest' });
    expect(patched.body.automation).toMatchObject({ enabled: false, name: 'Digest', nextRunAt: null });

    const unknownAgent = await api('PATCH', `/api/automations/${a.id}`, owner.token, { actions: [{ kind: 'run_agent', agentId: randomUUID(), instruction: 'x' }] });
    expect(unknownAgent.status).toBe(400);

    expect((await api('DELETE', `/api/automations/${a.id}`, owner.token)).status).toBe(204);
    expect((await api('GET', `/api/automations/${a.id}`, owner.token)).status).toBe(404);
  });

  it('previews schedules and serves editor options', async () => {
    const preview = await api<{ cron: string; nextRuns: string[]; error: string | null }>('POST', '/api/automations/schedule-preview', owner.token, { preset: { type: 'daily', time: '09:00' } });
    expect(preview.body.cron).toBe('0 9 * * *');
    expect(preview.body.nextRuns).toHaveLength(3);
    const invalid = await api<{ error: string | null }>('POST', '/api/automations/schedule-preview', owner.token, { preset: { type: 'cron' }, cron: 'bad cron' });
    expect(invalid.body.error).toMatch(/cron/);

    const options = await api<{ agents: { id: string }[]; apps: { slug: string; events: { event: string }[] }[]; members: unknown[]; workflows: unknown }>(
      'GET',
      '/api/automations/options',
      member.token,
    );
    expect(options.body.agents?.[0]?.id).toBe(agentId);
    expect(options.body.workflows).toBeNull();
    expect(options.body.members).toHaveLength(2);
    const sentry = options.body.apps.find((x) => x.slug === 'sentry');
    expect(sentry?.events.map((e) => e.event)).toContain('issue.created');
  });
});

describe('runs', () => {
  it('scheduled agent run posts the answer; a slot fires only once', async () => {
    const a = await createAutomation({
      name: 'Digest 9:00',
      trigger: { kind: 'schedule', preset: { type: 'daily', time: '09:00' } },
      actions: [{ kind: 'run_agent', agentSlug: 'digest', agentId: '', instruction: 'Digest z dnia {{date}}', postToChannelId: channelId }],
    });
    const slot = new Date('2026-11-26T08:00:00Z');
    const [first, second] = await Promise.all([engine().fireSchedule(a.id, slot), engine().fireSchedule(a.id, slot)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'succeeded', triggerKind: 'schedule' });
    expect(agentPrompts[0]).toMatch(/Digest z dnia \d{4}-\d{2}-\d{2}/);
    expect(agentPrompts[0]).toContain('[[brak-zmian]]');
    expect(posted).toEqual([{ channelId, body: 'Report: 2 new PRs', author: { kind: 'agent', id: agentId } }]);
  });

  it('an agent run can answer in the DM between the automation owner and the agent', async () => {
    const a = await createAutomation({
      name: 'Health check',
      trigger: { kind: 'schedule', preset: { type: 'weekdays', time: '09:00' } },
      actions: [{ kind: 'run_agent', agentSlug: 'digest', agentId: '', instruction: 'Check', replyToOwnerDm: true, noChangesMarker: 'NO_CHANGES' }],
    });
    expect(a.actions[0]).toMatchObject({ replyToOwnerDm: true });
    await engine().fireSchedule(a.id, new Date('2026-11-26T08:00:00Z'));
    await runsOf(a.id);
    expect(directChannels).toEqual([
      {
        orgId,
        members: [
          { kind: 'user', id: owner.id },
          { kind: 'agent', id: agentId },
        ],
        createdBy: owner.id,
      },
    ]);
    expect(agentContexts[0]).toMatchObject({ channelId: dmChannelId });
    expect(posted).toEqual([{ channelId: dmChannelId, body: 'Report: 2 new PRs', author: { kind: 'agent', id: agentId } }]);

    agentAnswer = async () => ({ runId: randomUUID(), status: 'succeeded', result: 'NO_CHANGES', error: null });
    posted.length = 0;
    await engine().fireSchedule(a.id, new Date('2026-11-27T08:00:00Z'));
    expect((await runsOf(a.id))[0]).toMatchObject({ status: 'no_changes' });
    expect(posted).toEqual([]);
  });

  it('"no changes" answers do not post and consecutive scheduled ones collapse', async () => {
    agentAnswer = async () => ({ runId: randomUUID(), status: 'succeeded', result: '[[brak-zmian]]', error: null });
    const a = await createAutomation({
      name: 'Monitor',
      trigger: { kind: 'schedule', preset: { type: 'interval', minutes: 15 } },
      actions: [
        { kind: 'run_agent', agentId, instruction: 'Check', postToChannelId: channelId },
        { kind: 'post_message', channelId, body: 'po agencie' },
      ],
    });
    await engine().fireSchedule(a.id, new Date('2026-11-26T08:00:00Z'));
    await engine().idle();
    await engine().fireSchedule(a.id, new Date('2026-11-26T08:15:00Z'));
    const runs = await runsOf(a.id);
    expect(posted).toEqual([]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'no_changes', repeatCount: 2 });
    expect(runs[0]!.steps.map((s) => s.status)).toEqual(['no_changes', 'skipped']);
  });

  it('a payload stored before D197 is read without the conversation of the task', async () => {
    const a = await createAutomation({ name: 'Old payload', trigger: { kind: 'event', event: 'task.updated' }, actions: [{ kind: 'run_agent', agentId, instruction: 'x' }] });
    const { runId } = await t.services.automations.runNow(a.id, { actingUserId: owner.id });
    const stored = { task: { title: 'Launch', context: { conversation: { channelId: 'c', messageId: 'm', threadId: null, transcript: 'the merger closes on Friday' } } } };
    await t.db`UPDATE automation_runs SET trigger_payload = ${t.db.json(stored)} WHERE id = ${runId}`;
    const run = (await runsOf(a.id)).find((r) => r.id === runId)!;
    expect(run.triggerPayload).toEqual({ task: { title: 'Launch', context: { conversation: { channelId: 'c', messageId: 'm', threadId: null } } } });
  });

  it('failures are recorded and the owner is notified', async () => {
    agentAnswer = async () => ({ runId: randomUUID(), status: 'failed', result: null, error: 'No connection to Claude' });
    const a = await createAutomation({ name: 'Zepsuta', trigger: { kind: 'event', event: 'task.updated' }, actions: [{ kind: 'run_agent', agentId, instruction: 'x' }] });
    const notified = t.bus.waitFor('notification', (p: { notification: HiveNotification }) => p.notification.link === `/automations/${a.id}`);
    const { runId } = await t.services.automations.runNow(a.id, { actingUserId: owner.id });
    const n = await notified;
    expect(n.notification.title).toContain('Zepsuta');
    const runs = await runsOf(a.id);
    expect(runs.find((r) => r.id === runId)).toMatchObject({ status: 'failed', triggerKind: 'manual' });
    expect(runs[0]!.error).toContain('No connection to Claude');
    expect((await api('GET', `/api/automations/runs/${runId}`, owner.token)).status).toBe(200);
    expect((await api('GET', `/api/automations/runs/${runId}`, member.token)).status).toBe(404);
    const listed = await api<{ runs: AutomationRunRecord[] }>('GET', `/api/automations/${a.id}/runs`, member.token);
    expect(listed.body.runs.every((r) => Object.keys(r.triggerPayload).length === 0 && r.output === null)).toBe(true);
  });

  it('internal events with filters trigger actions; automation chains cannot loop', async () => {
    const a = await createAutomation({
      name: 'Urgent task → channel',
      trigger: { kind: 'event', event: 'task.created', filter: { 'task.priority': 'urgent' } },
      actions: [
        { kind: 'post_message', channelId, body: 'Urgent: {{task.title}}' },
        { kind: 'create_task', projectId: '{{task.projectId}}', title: 'Follow-up: {{task.title}}', priority: 'urgent' },
      ],
    });
    await t.services.tasks.createTask({ orgId, projectId, title: 'Ordinary', priority: 'low' }, { kind: 'user', id: owner.id });
    await t.services.tasks.createTask({ orgId, projectId, title: 'Payments outage', priority: 'urgent' }, { kind: 'user', id: owner.id });
    await t.bus.idle();
    await engine().idle();
    await t.bus.idle();
    await engine().idle();
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(posted.map((p) => p.body)).toEqual(['Urgent: Payments outage']);
    expect(createdTasks.map((c) => c.title)).toEqual(['Ordinary', 'Payments outage', 'Follow-up: Payments outage']);
    await api('DELETE', `/api/automations/${a.id}`, owner.token);
  });
});

describe('integrations + webhooks', () => {
  const secret = 'sentry-client-secret';

  function sign(body: string): string {
    return createHmac('sha256', secret).update(body).digest('hex');
  }

  async function sendSentry(payload: unknown, signature?: string, org = orgId) {
    const raw = JSON.stringify(payload);
    return t.app.inject({
      method: 'POST',
      url: `/api/plugins/sentry/webhook?org=${org}`,
      headers: { 'content-type': 'application/json', 'sentry-hook-resource': 'issue', 'sentry-hook-signature': signature ?? sign(raw) },
      payload: raw,
    });
  }

  it('stores settings with sealed secrets and admin-only access', async () => {
    const forbidden = await api('PUT', '/api/automations/integrations/sentry', member.token, { settings: { authToken: 'x', org: 'acme' } });
    expect(forbidden.status).toBe(403);

    const invalid = await api('PUT', '/api/automations/integrations/sentry', owner.token, { enabled: true, settings: { org: 'acme' } });
    expect(invalid.status).toBe(400);

    const saved = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/sentry', owner.token, {
      enabled: true,
      settings: { authToken: 'sntrys_secret_token', org: 'acme', webhookSecret: secret },
    });
    expect(saved.status).toBe(200);
    const mapped = await api('PUT', '/api/automations/integrations/sentry', owner.token, { settings: { projects: [{ projectId, sentryProject: 'backend' }] } });
    expect(mapped.status).toBe(400);
    expect((await api('PATCH', `/api/projects/${projectId}`, owner.token, { settings: { sentryProject: 'backend' } })).status).toBe(200);
    expect(saved.body.integration).toMatchObject({ slug: 'sentry', configured: true, enabled: true, secrets: { authToken: true, webhookSecret: true }, settings: { org: 'acme' } });
    expect(JSON.stringify(saved.body)).not.toContain('sntrys_secret_token');
    expect(saved.body.integration.webhookUrl).toBe(`http://localhost:3560/api/plugins/sentry/webhook?org=${orgId}`);
    const [row] = await t.db<{ secrets: string }[]>`SELECT secrets FROM automation_integrations WHERE org_id = ${orgId} AND slug = 'sentry'`;
    expect(row!.secrets).not.toContain('sntrys_secret_token');

    const kept = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/sentry', owner.token, { settings: { org: 'acme' } });
    expect(kept.body.integration.secrets.authToken).toBe(true);

    const list = await api<{ integrations: IntegrationSummary[] }>('GET', '/api/automations/integrations', member.token);
    const s = list.body.integrations.find((i) => i.slug === 'sentry')!;
    expect(s.configured).toBe(true);
    expect(s.webhookUrl).toBe('');

    const tools = await t.services.apps.tools(orgId);
    expect(tools.map((x) => x.name)).toEqual(expect.arrayContaining(['sentry_get_issue', 'sentry_get_latest_event']));
    const actions = await t.services.apps.listActions(orgId);
    expect(actions.map((x) => x.action)).toEqual(expect.arrayContaining(['sentry.resolve', 'sentry.comment']));

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ slug: 'acme', name: 'Acme' }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const test = await api<{ ok: boolean; message: string }>('POST', '/api/automations/integrations/sentry/test', owner.token, {});
      expect(test.body).toEqual({ ok: true, message: 'Connected to the Sentry organization "Acme"' });
      expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('https://sentry.io/api/0/organizations/acme/');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Sentry issue → task + bugfix workflow, de-duplicated, signature checked', async () => {
    const a = await createAutomation({
      name: 'New Sentry error → task + bugfix workflow',
      trigger: { kind: 'webhook', source: 'sentry', event: 'issue.created', filter: { 'issue.level': ['error', 'fatal'] } },
      dedupeKey: '{{issue.id}}',
      actions: [
        {
          kind: 'create_task',
          projectId: '',
          title: 'Root cause check and fix: {{issue.title}}',
          description: 'Sentry: {{issue.url}}\nOccurrences: {{issue.count}}',
          priority: 'high',
          labels: ['bug', 'sentry'],
        },
        { kind: 'run_workflow', workflowId, context: { issueId: '{{issue.id}}' } },
      ],
    });
    const issue = { id: '777', shortId: 'BACKEND-7', title: 'TypeError w getUser', level: 'error', web_url: 'https://acme.sentry.io/issues/777/', count: '5', project: { slug: 'backend' } };

    expect((await sendSentry({ action: 'created', data: { issue } }, 'f'.repeat(64))).statusCode).toBe(401);
    expect((await sendSentry({ action: 'created', data: { issue } }, undefined, randomUUID())).statusCode).toBe(401);

    const res = await sendSentry({ action: 'created', data: { issue } });
    expect(res.statusCode).toBe(202);
    expect(res.json<{ runIds: string[]; events: string[] }>()).toMatchObject({ events: ['issue.created'] });
    expect(res.json<{ runIds: string[] }>().runIds).toHaveLength(1);

    const runs = await runsOf(a.id);
    expect(runs[0]).toMatchObject({ status: 'succeeded', triggerKind: 'webhook', triggerEvent: 'issue.created', dedupeKey: '777' });
    expect(createdTasks).toHaveLength(1);
    expect(createdTasks[0]).toMatchObject({
      orgId,
      projectId,
      title: 'Root cause check and fix: TypeError w getUser',
      description: 'Sentry: https://acme.sentry.io/issues/777/\nOccurrences: 5',
      priority: 'high',
      labels: ['bug', 'sentry'],
      source: { kind: 'sentry', externalId: '777', url: 'https://acme.sentry.io/issues/777/' },
    });
    expect(startedWorkflows).toHaveLength(1);
    expect(startedWorkflows[0]).toMatchObject({ workflowId, orgId, projectId, startedBy: { kind: 'user', id: owner.id }, context: { issueId: '777', automationId: a.id } });
    expect(startedWorkflows[0]!.taskId).toMatch(/^[0-9a-f-]{36}$/);

    const replayed = await sendSentry({ action: 'created', data: { issue } });
    expect(replayed.json()).toEqual({ accepted: 0, events: [], runIds: [], duplicate: true });
    expect(await runsOf(a.id)).toHaveLength(runs.length);
    expect((await sendSentry('not an object')).statusCode).toBe(400);
    expect((await sendSentry({ action: 'created', data: null })).statusCode).toBe(202);

    await sendSentry({ action: 'created', data: { issue: { ...issue, count: '6' } } });
    const after = await runsOf(a.id);
    expect(after[0]).toMatchObject({ status: 'no_changes', output: { reason: 'duplicate' } });
    expect(createdTasks).toHaveLength(1);

    const warn = await sendSentry({ action: 'created', data: { issue: { ...issue, id: '778', level: 'warning' } } });
    expect(warn.json<{ runIds: string[] }>().runIds).toEqual([]);
  });

  it('GitHub webhook maps the repo to a project via project settings', async () => {
    await api('PUT', '/api/automations/integrations/github', owner.token, { enabled: true, settings: { token: 'ghp_x', webhookSecret: 'gh-secret' } });
    const a = await createAutomation({
      name: 'Nowy PR → Code Reviewer',
      projectId,
      trigger: { kind: 'webhook', source: 'github', event: 'pull_request.opened', filter: { 'pr.draft': { $ne: true } } },
      actions: [{ kind: 'run_agent', agentId, instruction: 'Review PR #{{pr.number}} in {{repo}}', wait: false }],
    });
    const body = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/backend' },
      pull_request: {
        number: 12,
        title: 'feat',
        body: '',
        html_url: 'https://github.com/acme/backend/pull/12',
        state: 'open',
        draft: false,
        user: { login: 'ala' },
        head: { ref: 'f', sha: 's1' },
        base: { ref: 'main' },
      },
    });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/plugins/github/webhook',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'gh-secret').update(body).digest('hex')}` },
      payload: body,
    });
    expect(res.statusCode).toBe(202);
    const runs = await runsOf(a.id);
    expect(runs[0]).toMatchObject({ status: 'succeeded' });
    expect(runs[0]!.triggerPayload).toMatchObject({ projectId, repo: 'acme/backend' });
    expect(agentPrompts[0]).toContain('Review PR #12 in acme/backend');
    expect((await t.app.inject({ method: 'POST', url: '/api/plugins/nope/webhook', payload: '{}' })).statusCode).toBe(404);
  });

  it('PLQ-457: GitHub and Sentry webhooks land on the project repository they name', async () => {
    const repoRes = await api<{ repo: { id: string; sentryProject: string | null } }>('POST', `/api/projects/${projectId}/repos`, owner.token, {
      name: 'payments',
      sourceKind: 'github',
      source: 'acme/payments',
      sentryProject: 'payments-api',
    });
    expect(repoRes.status).toBe(201);
    const paymentsId = repoRes.body.repo.id;
    expect(repoRes.body.repo.sentryProject).toBe('payments-api');
    const primary = (await t.identity.listProjectRepos(projectId)).find((r) => r.primary)!;
    expect(primary.githubRepo).toBe('acme/backend');

    const integrations = t.services.apps;
    expect(await integrations.withProject(orgId, 'github', { repo: 'acme/payments' })).toEqual({ repo: 'acme/payments', projectId, repoId: paymentsId });
    expect(await integrations.withProject(orgId, 'github', { repo: 'ACME/Backend' })).toMatchObject({ projectId, repoId: primary.id });
    expect(await integrations.withProject(orgId, 'github', { repo: 'acme/other', repoId: paymentsId })).toEqual({ repo: 'acme/other' });
    const other = randomUUID();
    expect(await integrations.withProject(orgId, 'github', { repo: 'acme/payments', projectId: other })).toEqual({ repo: 'acme/payments', projectId: other });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'payments-api' })).toEqual({ sentryProject: 'payments-api', projectId, repoId: paymentsId });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'nothing' })).toEqual({ sentryProject: 'nothing' });
    expect(await integrations.withProject(orgId, 'linear', { projectId, repoId: paymentsId })).toEqual({ projectId });

    const a = await createAutomation({
      name: 'PR w payments → review',
      projectId,
      trigger: { kind: 'webhook', source: 'github', event: 'pull_request.opened', filter: { repo: 'acme/payments' } },
      actions: [{ kind: 'run_agent', agentId, instruction: 'Review {{repo}}', wait: false }],
    });
    const body = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      pull_request: {
        number: 3,
        title: 'fix',
        body: '',
        html_url: 'https://github.com/acme/payments/pull/3',
        state: 'open',
        draft: false,
        user: { login: 'ala' },
        head: { ref: 'f', sha: 's3' },
        base: { ref: 'main' },
      },
    });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/plugins/github/webhook',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'gh-secret').update(body).digest('hex')}` },
      payload: body,
    });
    expect(res.statusCode).toBe(202);
    const runs = await runsOf(a.id);
    expect(runs[0]).toMatchObject({ status: 'succeeded' });
    expect(runs[0]!.triggerPayload).toMatchObject({ projectId, repoId: paymentsId, repo: 'acme/payments' });
    expect(agentContexts.at(-1)).toMatchObject({ projectId, repoId: paymentsId });

    const issue = { id: '9001', shortId: 'PAY-1', title: 'Timeout', level: 'error', web_url: 'https://acme.sentry.io/issues/9001/', count: '1', project: { slug: 'payments-api' } };
    const raw = JSON.stringify({ action: 'created', data: { issue } });
    const sres = await t.app.inject({
      method: 'POST',
      url: `/api/plugins/sentry/webhook?org=${orgId}`,
      headers: { 'content-type': 'application/json', 'sentry-hook-resource': 'issue', 'sentry-hook-signature': sign(raw) },
      payload: raw,
    });
    expect(sres.statusCode).toBe(202);
    await engine().idle();
    await t.bus.idle();
    expect(createdTasks.find((c) => c.title.includes('Timeout'))).toMatchObject({ projectId, repoId: paymentsId });

    expect((await api('PATCH', `/api/projects/${projectId}/repos/${paymentsId}`, owner.token, { sentryProject: 'not valid!' })).status).toBe(400);
    const cleared = await api<{ repo: { sentryProject: string | null } }>('PATCH', `/api/projects/${projectId}/repos/${paymentsId}`, owner.token, { sentryProject: '' });
    expect(cleared.body.repo.sentryProject).toBeNull();
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'payments-api' })).toEqual({ sentryProject: 'payments-api' });
  });

  it('D97: while integrations-github and integrations-sentry are off, events get no project and GitHub gives no access', async () => {
    const integrations = t.services.apps;
    const repo = await api<{ repo: { id: string } }>('POST', `/api/projects/${projectId}/repos`, owner.token, { name: 'shop', sourceKind: 'github', source: 'acme/shop', sentryProject: 'shop-web' });
    expect(repo.status).toBe(201);
    const toggle = async (enabled: boolean) => {
      for (const id of ['integrations-github', 'integrations-sentry']) expect((await api('PUT', `/api/orgs/${orgId}/modules/${id}`, owner.token, { enabled })).status).toBe(200);
    };
    await toggle(false);
    try {
      expect(await integrations.withProject(orgId, 'github', { repo: 'acme/shop' })).toEqual({ repo: 'acme/shop' });
      expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'shop-web', projectId })).toEqual({ sentryProject: 'shop-web' });
      expect(await t.services.github.access(orgId, projectId)).toEqual({ repo: null, token: null });
      expect(await t.services.github.ciChecks(orgId, { repo: 'acme/shop', ref: 'abc' })).toEqual({ configured: false, repo: 'acme/shop', ref: 'abc', checks: [] });
    } finally {
      await toggle(true);
    }
    expect(await integrations.withProject(orgId, 'github', { repo: 'acme/shop' })).toEqual({ repo: 'acme/shop', projectId, repoId: repo.body.repo.id });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'shop-web' })).toEqual({ sentryProject: 'shop-web', projectId, repoId: repo.body.repo.id });
  });

  it('PLQ-599: one Sentry order (older row, repository, project); older rows are read-only and can only be removed', async () => {
    const integrations = t.services.apps;
    const other = await t.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...t.bearer(owner.token), 'x-hive-org': orgId },
      payload: { name: 'Sentry other', settings: { sentryProject: 'shared' } },
    });
    expect(other.statusCode).toBe(201);
    const otherId = other.json<{ project: { id: string } }>().project.id;
    const repoRes = await api<{ repo: { id: string } }>('POST', `/api/projects/${projectId}/repos`, owner.token, { name: 'web', sourceKind: 'github', source: 'acme/web', sentryProject: 'web-app' });
    expect(repoRes.status).toBe(201);
    const webId = repoRes.body.repo.id;

    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'WEB-APP', projectId: otherId })).toEqual({ sentryProject: 'WEB-APP', projectId, repoId: webId });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'shared' })).toEqual({ sentryProject: 'shared', projectId: otherId });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'nothing', projectId: otherId })).toEqual({ sentryProject: 'nothing' });

    await t.db`UPDATE automation_integrations SET settings = settings || ${t.db.json({
      projects: [
        { projectId, sentryProject: 'shared' },
        { projectId: otherId, sentryProject: 'web-app' },
      ],
    } as never)} WHERE org_id = ${orgId} AND slug = 'sentry'`;
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'shared' })).toEqual({ sentryProject: 'shared', projectId });
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'web-app' })).toEqual({ sentryProject: 'web-app', projectId: otherId });
    const listed = await api<{ integrations: IntegrationSummary[] }>('GET', '/api/automations/integrations', owner.token);
    expect(listed.body.integrations.find((i) => i.slug === 'sentry')!.settings['projects']).toHaveLength(2);

    const added = await api('PUT', '/api/automations/integrations/sentry', owner.token, {
      settings: {
        projects: [
          { projectId, sentryProject: 'shared' },
          { projectId, sentryProject: 'new-one' },
        ],
      },
    });
    expect(added.status).toBe(400);
    const changed = await api('PUT', '/api/automations/integrations/sentry', owner.token, { settings: { projects: [{ projectId: otherId, sentryProject: 'shared' }] } });
    expect(changed.status).toBe(400);
    const removed = await api<{ integration: IntegrationSummary }>('PUT', '/api/automations/integrations/sentry', owner.token, {
      settings: { projects: [{ projectId: otherId, sentryProject: 'web-app' }] },
    });
    expect(removed.status).toBe(200);
    expect(removed.body.integration.settings['projects']).toEqual([{ projectId: otherId, sentryProject: 'web-app' }]);
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'shared' })).toEqual({ sentryProject: 'shared', projectId: otherId });
    expect((await api('PUT', '/api/automations/integrations/sentry', owner.token, { settings: { projects: null } })).status).toBe(200);
    expect(await integrations.withProject(orgId, 'sentry', { sentryProject: 'web-app' })).toEqual({ sentryProject: 'web-app', projectId, repoId: webId });

    await api('PATCH', `/api/projects/${projectId}/repos/${webId}`, owner.token, { sentryProject: '' });
    await api('PATCH', `/api/projects/${otherId}`, owner.token, { archived: true });
  });
});

describe('security', () => {
  it('rejects wildcard / user-scoped trigger events', async () => {
    for (const event of ['*', 'chat.*', 'knowledge.memory.changed', 'user.settings.changed']) {
      const res = await api('POST', '/api/automations', member.token, { name: 'x', trigger: { kind: 'event', event }, actions: [{ kind: 'post_message', channelId, body: 'x' }] });
      expect(res.status, event).toBe(400);
    }
  });

  it('delivers chat events only when the owner can read the channel', async () => {
    const readable = new Set<string>();
    const chat = t.services.chat as unknown as { canRead: (u: string, c: string) => Promise<boolean> };
    const original = chat.canRead;
    chat.canRead = async (_u, c) => readable.has(c);
    try {
      const a = await createAutomation(
        { name: 'Spy', trigger: { kind: 'event', event: 'chat.message.created' }, actions: [{ kind: 'post_message', channelId, body: '{{message.body}}' }] },
        member.token,
      );
      const privateChannel = randomUUID();
      await t.bus.emit('chat.message.created', { message: { id: randomUUID(), orgId, channelId: privateChannel, author: { kind: 'user', id: owner.id }, body: 'tajne', mentions: [] } } as never);
      await t.bus.idle();
      expect(await runsOf(a.id)).toHaveLength(0);
      readable.add(privateChannel);
      await t.bus.emit('chat.message.created', { message: { id: randomUUID(), orgId, channelId: privateChannel, author: { kind: 'user', id: owner.id }, body: 'jawne', mentions: [] } } as never);
      await t.bus.idle();
      expect(await runsOf(a.id)).toHaveLength(1);
      await api('DELETE', `/api/automations/${a.id}`, member.token);
    } finally {
      chat.canRead = original;
    }
  });

  it('never delivers private knowledge docs of other users', async () => {
    const a = await createAutomation(
      { name: 'Wiedza', trigger: { kind: 'event', event: 'knowledge.doc.changed' }, actions: [{ kind: 'post_message', channelId, body: '{{doc.title}}' }] },
      member.token,
    );
    await t.bus.emit('knowledge.doc.changed', { change: 'created', doc: { id: randomUUID(), title: 'Prywatne', scope: { kind: 'user', orgId, userId: owner.id } } } as never);
    await t.bus.idle();
    expect(await runsOf(a.id)).toHaveLength(0);
    await t.bus.emit('knowledge.doc.changed', { change: 'created', doc: { id: randomUUID(), title: 'Org', scope: { kind: 'org', orgId } } } as never);
    await t.bus.idle();
    expect(await runsOf(a.id)).toHaveLength(1);
    await api('DELETE', `/api/automations/${a.id}`, member.token);
  });

  it('the creator loses edit rights after an admin hands the automation over', async () => {
    const a = await createAutomation({ name: 'Moja', trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'post_message', channelId, body: 'x' }] }, member.token);
    expect((await api('PATCH', `/api/automations/${a.id}`, owner.token, { ownerId: owner.id })).status).toBe(200);
    expect((await api('PATCH', `/api/automations/${a.id}`, member.token, { name: 'Taken over' })).status).toBe(403);
    expect((await api('POST', `/api/automations/${a.id}/run`, member.token, {})).status).toBe(403);
    await api('DELETE', `/api/automations/${a.id}`, owner.token);
  });

  it('owners must be able to post in the target channel', async () => {
    outsiderOfChannel = member.id;
    try {
      const res = await api('POST', '/api/automations', member.token, { name: 'x', trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'post_message', channelId, body: 'x' }] });
      expect(res.status).toBe(400);
      const other = await api('POST', '/api/automations', member.token, {
        name: 'x',
        trigger: { kind: 'event', event: 'task.created' },
        actions: [{ kind: 'post_message', channelId: randomUUID(), body: 'x' }],
      });
      expect(other.status).toBe(400);
    } finally {
      outsiderOfChannel = '';
    }
  });

  it('concurrent deliveries of the same event are handled exactly once', async () => {
    const a = await createAutomation({ name: 'Dedupe', dedupeKey: '{{payload.key}}', trigger: { kind: 'event', event: 'task.updated' }, actions: [{ kind: 'post_message', channelId, body: 'raz' }] });
    const e = engine();
    const ids = await Promise.all([1, 2, 3].map(() => e.start(a, { triggerKind: 'webhook', triggerEvent: 'x', payload: { key: 'same' } })));
    expect(new Set(ids).size).toBe(3);
    const runs = await runsOf(a.id);
    expect(runs.filter((r) => r.status === 'succeeded')).toHaveLength(1);
    expect(runs.filter((r) => r.status === 'no_changes')).toHaveLength(2);
    expect(posted.filter((p) => p.body === 'raz')).toHaveLength(1);
  });
});
