import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { givenRunTitle, runMessage } from '@hive/contracts';
import type { Agent, AgentRunResult, AgentsService, ChatService, Message, Task, TaskDetailResponse, WorkflowRun, WorkflowsService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { TaskActivity, TaskColumn, TaskComment } from './types.ts';

let t: TestApp;
let owner: { token: string; id: string };
let member: { token: string; id: string };
let orgId: string;
let projectId: string;

const agentId = randomUUID();
const runId = randomUUID();
const workflowId = randomUUID();
const workflowRunId = randomUUID();
const channelId = randomUUID();
const rootMessageId = randomUUID();
let finishRun: (r: AgentRunResult) => void = () => {};

const runAgent = vi.fn<AgentsService['runAgent']>(async (id) => ({
  runId,
  agentId: id,
  events: (async function* () {})(),
  onEvent: () => () => {},
  done: new Promise<AgentRunResult>((resolve) => {
    finishRun = resolve;
  }),
  cancel: async () => {},
}));

const startRun = vi.fn<WorkflowsService['startRun']>(async (input) => ({
  id: workflowRunId,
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
}));

function agent(): Agent {
  return {
    id: agentId,
    orgId,
    slug: 'implementer',
    name: 'Implementer',
    avatar: '🤖',
    role: 'dev',
    description: '',
    persona: '',
    instructions: '',
    model: 'sonnet',
    provider: 'claude',
    skills: [],
    apps: [],
    permissions: 'full',
    knowledgeScope: { kind: 'org' },
    authorId: null,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const message = (id: string, body: string, threadId: string | null): Message => ({
  id,
  channelId,
  threadId,
  author: { kind: 'user', id: owner.id },
  body,
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: new Date().toISOString(),
});

beforeAll(async () => {
  t = await createTestApp({ modules: ['tasks'] });
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bartek@example.com', 'Bartek');
  owner = { token: a.token, id: a.user.id };
  member = { token: b.token, id: b.user.id };
  const me = (await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(owner.token) })).json() as { orgs: { id: string }[] };
  orgId = me.orgs[0]!.id;
  const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Web App' } });
  expect(res.statusCode).toBe(201);
  projectId = (res.json() as { project: { id: string } }).project.id;

  t.services.provide('agents', {
    runAgent,
    getAgent: async (id: string) => (id === agentId ? agent() : null),
    getAgentBySlug: async () => null,
    listAgents: async () => [agent()],
    getRun: async () => null,
  } as unknown as AgentsService);
  const workflows = {
    startRun,
    approveGate: async () => {
      throw new Error('n/a');
    },
    getRun: async () => null,
  } as unknown as WorkflowsService;
  t.services.provide('workflows', workflows);
  t.services.provide('taskWorkflows', workflows);
  t.services.provide('chat', {
    postMessage: async () => {
      throw new Error('n/a');
    },
    getThreadTranscript: async () => ({
      channelId,
      threadId: rootMessageId,
      messages: [message(rootMessageId, 'Google login does not work on desktop\ndetails…', null), message(randomUUID(), 'Confirmed, error 500', rootMessageId)],
      markdown: '**Ala**: Google login does not work on desktop\n**Bartek**: Confirmed, error 500',
    }),
    getChannelUserIds: async () => [owner.id],
    canRead: async (userId: string) => userId === owner.id,
    ensureDirectChannel: async () => ({ channelId }),
  } as unknown as ChatService);
});

afterAll(() => t.close());

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, token = owner.token) =>
  t.app.inject({ method, url: `/api/tasks${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });

async function createTask(body: Record<string, unknown>, token = owner.token): Promise<Task> {
  const res = await api('POST', '', { projectId, ...body }, token);
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { task: Task }).task;
}

async function board(): Promise<{ columns: TaskColumn[]; tasks: Task[] }> {
  const res = await api('GET', `/projects/${projectId}/board`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { columns: TaskColumn[]; tasks: Task[] };
}

describe('tasks', () => {
  it('requires auth', async () => {
    const res = await t.app.inject({ method: 'GET', url: `/api/tasks/projects/${projectId}/board` });
    expect(res.statusCode).toBe(401);
  });

  it('creates tasks with per-project numbers on a board with default columns', async () => {
    const created = t.bus.waitFor('task.created');
    const a = await createTask({ title: '  First task ', labels: ['bug', 'Bug', ' ui '], priority: 'high' });
    expect((await created).task.id).toBe(a.id);
    const b = await createTask({ title: 'Second', status: 'todo', assignee: { kind: 'user', id: member.id } });
    expect(a).toMatchObject({ number: 1, title: 'First task', status: 'backlog', labels: ['bug', 'ui'], priority: 'high', source: { kind: 'hive' } });
    expect(b).toMatchObject({ number: 2, status: 'todo', assignee: { kind: 'user', id: member.id } });
    const { columns, tasks } = await board();
    expect(columns.map((c) => c.key)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
    expect(columns.map((c) => c.name)).toEqual(['Backlog', 'To do', 'In progress', 'In review', 'Done']);
    expect(tasks.map((x) => x.number).sort()).toEqual([1, 2]);
  });

  it('validates input', async () => {
    expect((await api('POST', '', { projectId, title: '' })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId, title: 'x', status: 'nope' })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId, title: 'x', assignee: { kind: 'user', id: randomUUID() } })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId, title: 'x', assignee: { kind: 'agent', id: randomUUID() } })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId: randomUUID(), title: 'x' })).statusCode).toBe(404);
    expect((await api('GET', `/${randomUUID()}`)).statusCode).toBe(404);
  });

  it('answers 400 validation_failed for malformed route params', async () => {
    const task = await createTask({ title: 'Params' });
    const requests: ['GET' | 'PATCH' | 'DELETE', string][] = [
      ['GET', '/not-a-uuid'],
      ['GET', '/projects/not-a-uuid/board'],
      ['PATCH', `/projects/${projectId}/boards/not-a-uuid`],
      ['DELETE', `/${task.id}/comments/not-a-uuid`],
    ];
    for (const [method, url] of requests) {
      const res = await api(method, url, method === 'PATCH' ? { name: 'x' } : undefined);
      expect(res.statusCode, url).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code, url).toBe('validation_failed');
    }
  });

  it('updates fields, records activity and emits events', async () => {
    const task = await createTask({ title: 'To update' });
    const updated = t.bus.waitFor('task.updated', (p) => p.task.id === task.id);
    const res = await api('PATCH', `/${task.id}`, { status: 'in_progress', priority: 'urgent', labels: ['backend'], description: 'Description', dueAt: '2026-12-24T10:00:00.000Z' }, member.token);
    expect(res.statusCode, res.body).toBe(200);
    const ev = await updated;
    expect(ev.changes).toEqual(expect.arrayContaining(['status', 'priority', 'labels', 'description', 'dueAt']));
    expect(ev.task).toMatchObject({ status: 'in_progress', priority: 'urgent', labels: ['backend'], dueAt: '2026-12-24T10:00:00.000Z' });

    const detail = (await api('GET', `/${task.id}`)).json() as { activity: TaskActivity[]; key: string };
    expect(detail.key).toMatch(/^WEBA-\d+$/);
    const kinds = detail.activity.map((a) => a.kind);
    expect(kinds).toEqual(['created', 'updated', 'status_changed', 'priority_changed', 'labels_changed']);
    expect(detail.activity.find((a) => a.kind === 'status_changed')!.data).toMatchObject({ from: 'backlog', to: 'in_progress', toName: 'In progress' });
    expect(detail.activity[1]!.actor).toEqual({ kind: 'user', id: member.id });

    await api('PATCH', `/${task.id}`, { status: 'in_progress' });
    const again = (await api('GET', `/${task.id}/activity`)).json() as { activity: TaskActivity[] };
    expect(again.activity).toHaveLength(5);
    expect((await api('PATCH', `/${task.id}`, { status: 'nope' })).statusCode).toBe(400);
  });

  it('moves tasks between and within columns', async () => {
    const x = await createTask({ title: 'X', status: 'done' });
    const y = await createTask({ title: 'Y', status: 'done' });
    const z = await createTask({ title: 'Z', status: 'todo' });
    const order = async () =>
      (await board()).tasks
        .filter((t) => t.status === 'done')
        .sort((a, b) => a.position - b.position)
        .map((t) => t.title);
    expect(await order()).toEqual(['X', 'Y']);
    expect((await api('POST', `/${z.id}/move`, { status: 'done', index: 0 })).statusCode).toBe(200);
    expect(await order()).toEqual(['Z', 'X', 'Y']);
    await api('POST', `/${x.id}/move`, { status: 'done', index: 2 });
    expect(await order()).toEqual(['Z', 'Y', 'X']);
    await api('POST', `/${y.id}/move`, { status: 'done', index: 1 });
    expect(await order()).toEqual(['Z', 'Y', 'X']);
    expect((await api('POST', `/${y.id}/move`, { status: 'nowhere' })).statusCode).toBe(400);
  });

  it('filters by assignee, label, source and text', async () => {
    const list = async (qs: string) => ((await api('GET', `/projects/${projectId}/tasks?${qs}`)).json() as { tasks: Task[] }).tasks.map((x) => x.title);
    await createTask({ title: 'Raport miesięczny', assignee: { kind: 'user', id: owner.id }, labels: ['raport'] });
    expect(await list('assignee=me')).toEqual(['Raport miesięczny']);
    expect(await list(`assignee=user:${member.id}`)).toEqual(['Second']);
    expect(await list('label=raport,bug')).toEqual(expect.arrayContaining(['Raport miesięczny', 'First task']));
    expect(await list('q=miesieczny')).toEqual(['Raport miesięczny']);
    expect(await list('q=raport')).toEqual(['Raport miesięczny']);
    expect(await list('source=linear')).toEqual([]);
    expect((await list('assignee=none')).length).toBeGreaterThan(2);
    const labels = (await api('GET', `/projects/${projectId}/labels`)).json() as { labels: { label: string; count: number }[] };
    expect(labels.labels.map((l) => l.label)).toEqual(expect.arrayContaining(['bug', 'raport', 'backend']));
  });

  it('configures columns and moves tasks out of removed ones', async () => {
    const qa = await createTask({ title: 'In review', status: 'in_review' });
    const columnsEvent = t.bus.waitFor('task.columns.updated');
    const res = await api('PUT', `/projects/${projectId}/columns`, {
      columns: [
        { key: 'backlog', name: 'Ideas' },
        { key: 'todo', name: 'To do' },
        { key: 'in_progress', name: 'In progress' },
        { name: 'Tests QA', color: '#ff0000' },
        { key: 'done', name: 'Done', isDone: true },
      ],
      moveTo: 'in_progress',
    });
    expect(res.statusCode, res.body).toBe(200);
    const { columns } = res.json() as { columns: TaskColumn[] };
    expect(columns.map((c) => c.key)).toEqual(['backlog', 'todo', 'in_progress', 'tests_qa', 'done']);
    expect(columns[0]!.name).toBe('Ideas');
    expect((await columnsEvent).columns).toHaveLength(5);
    const moved = (await api('GET', `/${qa.id}`)).json() as { task: Task };
    expect(moved.task.status).toBe('in_progress');
    expect((await api('PUT', `/projects/${projectId}/columns`, { columns: [] })).statusCode).toBe(400);
    expect(
      (
        await api('PUT', `/projects/${projectId}/columns`, {
          columns: [
            { key: 'a', name: 'A' },
            { key: 'a', name: 'B' },
          ],
        })
      ).statusCode,
    ).toBe(400);
    await api('PUT', `/projects/${projectId}/columns`, {
      columns: [
        { key: 'backlog', name: 'Backlog' },
        { key: 'todo', name: 'To do' },
        { key: 'in_progress', name: 'In progress' },
        { key: 'in_review', name: 'In review' },
        { key: 'done', name: 'Done', isDone: true },
      ],
    });
  });

  it('handles comments with author permissions and notifies the assignee', async () => {
    const task = await createTask({ title: 'With comments', assignee: { kind: 'user', id: member.id } });
    const notified = t.bus.waitFor('notification', (p) => p.notification.title.startsWith('New comment'));
    const res = await api('POST', `/${task.id}/comments`, { body: 'Please take a look' });
    expect(res.statusCode).toBe(201);
    const { comment } = res.json() as { comment: TaskComment };
    expect((await notified).notification.link).toBe(`/tasks/${task.id}`);
    expect((await api('PATCH', `/${task.id}/comments/${comment.id}`, { body: 'hack' }, member.token)).statusCode).toBe(403);
    const edited = await api('PATCH', `/${task.id}/comments/${comment.id}`, { body: 'Please take a look 🙏' });
    expect((edited.json() as { comment: TaskComment }).comment.editedAt).not.toBeNull();
    expect((await api('DELETE', `/${task.id}/comments/${comment.id}`, undefined, member.token)).statusCode).toBe(403);
    expect((await api('DELETE', `/${task.id}/comments/${comment.id}`)).statusCode).toBe(204);
    expect(((await api('GET', `/${task.id}/comments`)).json() as { comments: TaskComment[] }).comments).toHaveLength(0);
  });

  it('creates a task from a conversation with the transcript as context', async () => {
    const res = await api('POST', '/from-conversation', { projectId, messageId: rootMessageId });
    expect(res.statusCode, res.body).toBe(201);
    const { task } = res.json() as { task: Task };
    expect(task.title).toBe('Google login does not work on desktop');
    expect(task.context.conversation).toMatchObject({ channelId, messageId: rootMessageId, threadId: rootMessageId });
    expect(JSON.stringify(task)).not.toContain('error 500');
    const { conversation } = (await api('GET', `/${task.id}`)).json() as TaskDetailResponse;
    expect(conversation).toEqual({ readable: true, transcript: expect.stringContaining('error 500') });
    expect(task.links).toEqual([{ kind: 'message', channelId, messageId: rootMessageId }]);
    expect((await api('POST', '/from-conversation', { projectId, messageId: rootMessageId }, member.token)).statusCode).toBe(403);
  });

  it('assigns a task to an agent and runs it with the task context', async () => {
    const task = await createTask({ title: 'Fix the login', description: 'Details in the conversation', status: 'todo' });
    const assignees = (await api('GET', '/assignees')).json() as { users: { id: string }[]; agents: { id: string }[] };
    expect(assignees.agents.map((a) => a.id)).toEqual([agentId]);
    expect(assignees.users.map((u) => u.id)).toEqual(expect.arrayContaining([owner.id, member.id]));

    const res = await api('POST', `/${task.id}/assign-agent`, { agentId, instruction: 'Add a regression test' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { task: Task; runId: string };
    expect(body.runId).toBe(runId);
    expect(body.task).toMatchObject({ assignee: { kind: 'agent', id: agentId }, status: 'in_progress' });
    const [calledAgent, opts] = runAgent.mock.calls[0]!;
    expect(calledAgent).toBe(agentId);
    expect(opts.actingUserId).toBe(owner.id);
    expect(opts.context).toMatchObject({ taskId: task.id, projectId, runTitle: 'Fix the login' });
    expect(opts.prompt).toContain('Fix the login');
    expect(opts.prompt).toContain('Add a regression test');
    expect(givenRunTitle({ prompt: opts.prompt, context: { taskId: task.id } })).toBe('Fix the login');
    expect(runMessage(opts)).toBe('Details in the conversation\n\nAdd a regression test');
    expect((body.task.context['agentRuns'] as { status: string }[])[0]!.status).toBe('running');

    finishRun({ runId, status: 'succeeded', result: 'Fixed in PR #12', error: null });
    await vi.waitFor(async () => {
      const d = (await api('GET', `/${task.id}`)).json() as { task: Task; comments: TaskComment[]; activity: TaskActivity[] };
      expect(d.comments.map((c) => c.body)).toEqual(['Fixed in PR #12']);
      expect(d.comments[0]!.author).toEqual({ kind: 'agent', id: agentId });
      expect(d.task.status).toBe('in_review');
      expect((d.task.context['agentRuns'] as { status: string }[])[0]!.status).toBe('succeeded');
      expect(d.activity.map((a) => a.kind)).toEqual(expect.arrayContaining(['agent_run_started', 'agent_run_finished']));
    });
    await t.bus.emit('agent.run.finished', { runId, agentId, status: 'succeeded', result: 'Fixed in PR #12', error: null });
    await t.bus.idle();
    const d = (await api('GET', `/${task.id}`)).json() as { comments: TaskComment[] };
    expect(d.comments).toHaveLength(1);
    expect((await api('POST', `/${task.id}/assign-agent`, { agentId: randomUUID() })).statusCode).toBe(400);
  });

  it('starts a workflow for a task and records its outcome', async () => {
    const task = await createTask({ title: 'Feature', startWorkflowId: workflowId });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ workflowId, taskId: task.id, orgId, projectId }));
    expect(task.links).toEqual([{ kind: 'workflow_run', runId: workflowRunId }]);
    const run: WorkflowRun = { ...(await startRun.mock.results[0]!.value), status: 'succeeded', finishedAt: new Date().toISOString() };
    await t.bus.emit('workflow.run.updated', { run });
    await t.bus.emit('workflow.run.updated', { run });
    await t.bus.idle();
    const { activity } = (await api('GET', `/${task.id}/activity`)).json() as { activity: TaskActivity[] };
    expect(activity.filter((a) => a.kind === 'workflow_finished')).toHaveLength(1);
    expect(activity.map((a) => a.kind)).toContain('workflow_started');

    const other = await createTask({ title: 'Second workflow' });
    const res = await api('POST', `/${other.id}/run-workflow`, { workflowId });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { runId: string }).runId).toBe(workflowRunId);
  });

  it('passes the trigger provenance to a workflow started for a new task (p.3b)', async () => {
    startRun.mockClear();
    const provenance = { kind: 'webhook' as const, sourceId: 'sentry:1', onBehalfOfOwner: false };
    const task = await t.services.tasks.createTask({ orgId, projectId, title: 'From a webhook', startWorkflowId: workflowId, startWorkflowProvenance: provenance }, { kind: 'user', id: owner.id });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ workflowId, taskId: task.id, provenance }));
    startRun.mockClear();
    await t.services.tasks.createTask({ orgId, projectId, title: 'By hand', startWorkflowId: workflowId }, { kind: 'user', id: owner.id });
    expect(startRun.mock.calls[0]![0]).not.toHaveProperty('provenance');
  });

  it('deletes tasks', async () => {
    const task = await createTask({ title: 'To delete' });
    const deleted = t.bus.waitFor('task.deleted', (p) => p.taskId === task.id);
    expect((await api('DELETE', `/${task.id}`)).statusCode).toBe(204);
    expect((await deleted).projectId).toBe(projectId);
    expect((await api('GET', `/${task.id}`)).statusCode).toBe(404);
  });

  it('exposes the service to other modules', async () => {
    const task = await t.services.tasks.createTask({ orgId, projectId, title: 'From an automation' }, { kind: 'system' });
    expect(task.createdBy).toEqual({ kind: 'system' });
    const updated = await t.services.tasks.updateTask(task.id, { status: 'done' }, { kind: 'agent', id: agentId });
    expect(updated.status).toBe('done');
    expect((await t.services.tasks.getTask(task.id))?.status).toBe('done');
    await expect(t.services.tasks.createTask({ orgId: randomUUID(), projectId, title: 'x' }, { kind: 'system' })).rejects.toThrow(/Project not found/);
  });
});
