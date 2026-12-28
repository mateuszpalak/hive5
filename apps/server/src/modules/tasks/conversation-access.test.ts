import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Agent, AgentRunResult, AgentsService, Id, RunAgentOptions, Task, TaskDetailResponse, WorkflowGraph, WorkflowNode, WorkflowRun } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../test/helpers.ts';

type Person = { token: string; id: Id };
type Place = 'public' | 'private' | 'dm';

const SECRET = 'the merger closes on Friday';
const AGENT_ID = randomUUID();

let t: TestApp;
let admin: Person;
let author: Person;
let reader: Person;
let outsider: Person;
let orgId: Id;
let projectId: Id;
let workflowId: Id;
const channels = {} as Record<Place, Id>;
const tasks = {} as Record<Place, Task>;
const agentRuns: RunAgentOptions[] = [];
const events: { type: string; payload: unknown }[] = [];

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, who: Person, payload?: object): Promise<T> {
  const res = await t.app.inject({ method, url: `/api${url}`, headers: t.bearer(who.token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return (res.body ? res.json() : undefined) as T;
}

const detail = (who: Person, place: Place) => call<TaskDetailResponse>('GET', `/tasks/${tasks[place].id}`, who);
const run = (who: Person, id: Id) => call<{ run: WorkflowRun }>('GET', `/workflows/runs/${id}`, who);

async function taskFrom(channelId: Id): Promise<Task> {
  const { message } = await call<{ message: { id: Id } }>('POST', `/chat/channels/${channelId}/messages`, author, { body: `Note\n${SECRET}` });
  return (await call<{ task: Task }>('POST', '/tasks/from-conversation', author, { projectId, messageId: message.id, title: 'Prepare the launch' })).task;
}

async function promptOfRunBy(who: Person, place: Place): Promise<RunAgentOptions> {
  agentRuns.length = 0;
  await call('POST', `/tasks/${tasks[place].id}/assign-agent`, who, { agentId: AGENT_ID });
  return agentRuns[0]!;
}

const agent = (): Agent => {
  const now = new Date().toISOString();
  return {
    id: AGENT_ID,
    orgId,
    slug: 'writer',
    name: 'Writer',
    avatar: null,
    role: '',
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
    createdAt: now,
    updatedAt: now,
  };
};

const node = (id: string, kind: WorkflowNode['kind'], config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });

beforeAll(async () => {
  t = await createTestApp({ modules: ['tasks', 'chat', 'workflows'] });
  const login = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@example.com`, name);
    return { token: s.token, id: s.user.id };
  };
  admin = await login('admin');
  author = await login('author');
  reader = await login('reader');
  outsider = await login('outsider');
  orgId = (await call<{ orgs: { id: Id }[] }>('GET', '/orgs', admin)).orgs[0]!.id;
  projectId = (await call<{ project: { id: Id } }>('POST', '/projects', admin, { name: 'Launch' })).project.id;
  const agents = {
    getAgent: async (id: Id) => (id === AGENT_ID ? agent() : null),
    getAgentBySlug: async () => agent(),
    listAgents: async () => [agent()],
    getRun: async () => null,
    runAgent: async (agentId: Id, options: RunAgentOptions) => {
      agentRuns.push(options);
      const result: AgentRunResult = { runId: randomUUID(), status: 'succeeded', result: 'Done', error: null };
      return { runId: result.runId, agentId, events: (async function* () {})(), onEvent: () => () => {}, done: Promise.resolve(result), cancel: async () => {} };
    },
  } as unknown as AgentsService;
  t.services.provide('agents', agents);
  t.services.provide('chatAgents', agents);
  t.bus.onAny((type, payload) => {
    if (/^(task|workflow)\./.test(type)) events.push({ type, payload });
  });

  for (const place of ['public', 'private'] as const) {
    channels[place] = (await call<{ channel: { id: Id } }>('POST', '/chat/channels', author, { name: `launch-${place}`, kind: place })).channel.id;
  }
  await call('POST', `/chat/channels/${channels.private}/members`, author, { members: [{ kind: 'user', id: reader.id }] });
  channels.dm = (await call<{ channel: { id: Id } }>('POST', '/chat/dms', author, { members: [{ kind: 'user', id: reader.id }] })).channel.id;
  for (const place of ['public', 'private', 'dm'] as const) tasks[place] = await taskFrom(channels[place]);

  const graph: WorkflowGraph = {
    nodes: [node('start', 'start'), node('prd', 'agent', { agentId: AGENT_ID, instruction: 'PRD\n{{task.context.conversation.transcript}}' }), node('end', 'end')],
    edges: [
      { id: 'a', source: 'start', target: 'prd' },
      { id: 'b', source: 'prd', target: 'end' },
    ],
  };
  workflowId = (await call<{ workflow: { id: Id } }>('POST', '/workflows', author, { name: 'PRD', graph })).workflow.id;
});

afterAll(() => t.close());

beforeEach(() => {
  events.length = 0;
  agentRuns.length = 0;
});

describe('the conversation of a task (D197)', () => {
  it.each<[Place, 'admin' | 'reader' | 'outsider', boolean]>([
    ['public', 'admin', true],
    ['public', 'reader', true],
    ['public', 'outsider', true],
    ['private', 'admin', false],
    ['private', 'reader', true],
    ['private', 'outsider', false],
    ['dm', 'admin', false],
    ['dm', 'reader', true],
    ['dm', 'outsider', false],
  ])('%s conversation, %s: transcript %s', async (place, who, readable) => {
    const body = await detail({ admin, reader, outsider }[who], place);
    expect(JSON.stringify(body).includes(SECRET)).toBe(readable);
    expect(body.conversation).toEqual(readable ? { readable: true, transcript: expect.stringContaining(SECRET) } : { readable: false });
    expect(body.task.title).toBe('Prepare the launch');
  });

  it('follows the access of today, not of the day the task was made', async () => {
    const members = `/chat/channels/${channels.private}/members`;
    await call('POST', members, author, { members: [{ kind: 'user', id: outsider.id }] });
    expect((await detail(outsider, 'private')).conversation?.readable).toBe(true);
    await call('POST', `/chat/channels/${channels.private}/leave`, outsider);
    expect((await detail(outsider, 'private')).conversation).toEqual({ readable: false });
  });

  it('leaves the transcript out of lists, the board, write responses and events, also for its reader', async () => {
    const id = tasks.dm.id;
    const answers = [
      await call('GET', `/tasks/projects/${projectId}/tasks`, author),
      await call('GET', `/tasks/projects/${projectId}/tasks?q=merger`, author),
      await call('GET', `/tasks/projects/${projectId}/board?board=all`, author),
      await call('PATCH', `/tasks/${id}`, author, { priority: 'high' }),
      await call('POST', `/tasks/${id}/move`, author, { status: 'todo' }),
      await taskFrom(channels.dm),
    ];
    await t.bus.idle();
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['task.created', 'task.updated']));
    for (const value of [...answers, ...events]) expect(JSON.stringify(value)).not.toContain(SECRET);
  });

  it('does not find a task by words of its conversation', async () => {
    const { tasks: found } = await call<{ tasks: Task[] }>('GET', `/tasks/projects/${projectId}/tasks?q=merger`, outsider);
    expect(found).toEqual([]);
  });

  it('keeps the stored transcript when the context is written again', async () => {
    const task = await t.services.tasks.getTask(tasks.dm.id);
    await t.services.tasks.updateTask(task!.id, { context: { ...task!.context, linear: { id: 'l1' } } }, { kind: 'system' });
    expect((await detail(reader, 'dm')).conversation).toEqual({ readable: true, transcript: expect.stringContaining(SECRET) });
  });

  it('never moves the transcript to another conversation', async () => {
    const task = await taskFrom(channels.dm);
    await t.services.tasks.updateTask(task.id, { context: { conversation: { ...task.context.conversation!, channelId: channels.public } } }, { kind: 'system' });
    expect(JSON.stringify(await call('GET', `/tasks/${task.id}`, outsider))).not.toContain(SECRET);
  });
});

describe('agent runs on the task', () => {
  it('get the conversation when the person who starts them may read it', async () => {
    const options = await promptOfRunBy(reader, 'dm');
    expect(options.prompt).toContain(SECRET);
    expect(options.context).toMatchObject({ channelId: channels.dm, transcript: expect.stringContaining(SECRET) });
    await t.bus.idle();
    expect((await detail(reader, 'dm')).conversation?.readable).toBe(true);
  });

  it('get neither the conversation nor its channel for another person', async () => {
    for (const person of [outsider, admin]) {
      const options = await promptOfRunBy(person, 'dm');
      expect(JSON.stringify(options)).not.toContain(SECRET);
      expect(options.prompt).toContain('not included');
      expect(options.context).not.toHaveProperty('channelId');
    }
  });
});

describe('workflow runs on the task', () => {
  const finished = (id: Id) => waitUntil(async () => (await t.services.workflows.getRun(id))?.status === 'succeeded');
  const promptOf = (id: Id) => agentRuns.find((r) => r.context?.workflowRunId === id)!.prompt;

  it('get the conversation for its reader, and show it on no run page', async () => {
    const { runId } = await call<{ runId: Id }>('POST', `/tasks/${tasks.dm.id}/run-workflow`, reader, { workflowId });
    await finished(runId);
    expect(promptOf(runId)).toContain(SECRET);
    await t.bus.idle();
    for (const value of [await run(reader, runId), await run(author, runId), await run(admin, runId), await call('GET', '/workflows/runs', author), ...events]) {
      expect(JSON.stringify(value)).not.toContain(SECRET);
    }
  });

  it('do not get it for another person', async () => {
    const { runId } = await call<{ runId: Id }>('POST', `/tasks/${tasks.dm.id}/run-workflow`, outsider, { workflowId });
    await finished(runId);
    expect(promptOf(runId)).not.toContain(SECRET);
  });

  it('get only a public conversation when nobody started them', async () => {
    const start = (place: Place) =>
      t.services.workflows.startRun({
        workflowId,
        orgId,
        taskId: tasks[place].id,
        startedBy: { kind: 'user', id: author.id },
        provenance: { kind: 'event', sourceId: 'automation:a', onBehalfOfOwner: true },
      });
    const [open, dm] = [await start('public'), await start('dm')];
    const stored = await t.db<{ id: Id; context: unknown }[]>`SELECT id, context FROM workflow_runs WHERE id = ANY(${[open.id, dm.id]}::uuid[])`;
    const holdsTranscript = (id: Id) => JSON.stringify(stored.find((r) => r.id === id)!.context).includes(SECRET);
    expect(holdsTranscript(open.id)).toBe(true);
    expect(holdsTranscript(dm.id)).toBe(false);
  });
});
