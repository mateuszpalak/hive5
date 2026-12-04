import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor, AuthTokenResponse, CreateTaskInput, Id, Task, TasksService, UpdateTaskInput } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentRun } from '@hive/contracts';
import type { AgentDetails } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-614 (PLQ-604 e2, D66): an agent run with a project (`agent_runs.project_id`) works only inside
 * it. The task tools (get_task, create_task, update_task) only touch that project's tasks;
 * post_message writes only in the run's own conversation, channels of that project and channels
 * without a project. A run without a project keeps the old behaviour. Real runs through the fake
 * provider ("tool:<name> <json>" calls the Hive5 tool), real chat module, fake tasks service.
 */

let t: TestApp;
let ala: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let agent: AgentDetails;
let shopId: Id;
let docsId: Id;
let shopChannel: Id;
let docsChannel: Id;
let openChannel: Id;
let shopTask: Task;
let docsTask: Task;

const tasks = new Map<Id, Task>();
const created: CreateTaskInput[] = [];
const updated: Id[] = [];

function task(projectId: Id, title: string): Task {
  const row = { id: crypto.randomUUID(), orgId, projectId, number: tasks.size + 1, title, description: '', status: 'todo', priority: 'none', labels: [], context: {} } as unknown as Task;
  tasks.set(row.id, row);
  return row;
}

const fakeTasks = {
  getTask: async (id: Id) => tasks.get(id) ?? null,
  async createTask(input: CreateTaskInput, _actor: Actor) {
    created.push(input);
    return task(input.projectId, input.title);
  },
  async updateTask(id: Id, patch: UpdateTaskInput) {
    updated.push(id);
    const row = { ...tasks.get(id)!, ...(patch.status ? { status: patch.status } : {}) } as Task;
    tasks.set(id, row);
    return row;
  },
} as unknown as TasksService;

/** run one Hive5 tool call in a run with this context; the tool result is the run's result */
async function callTool(context: Record<string, unknown>, tool: string, input: unknown): Promise<{ run: AgentRun; error: boolean; text: string }> {
  const handle = await t.services.agents.runAgent(agent.id, { prompt: `tool:${tool} ${JSON.stringify(input)}`, actingUserId: ala.user.id, context: context as never });
  await handle.done;
  await t.bus.idle();
  const run = (await t.services.agents.getRun(handle.runId))!;
  return { run, error: run.status === 'failed', text: run.result ?? '' };
}

async function messagesIn(channelId: Id): Promise<string[]> {
  const rows = await t.db<{ body: string }[]>`SELECT body FROM chat_messages WHERE channel_id = ${channelId} ORDER BY created_at`;
  return rows.map((r) => r.body);
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('tasks', fakeTasks);
  ala = await t.login('ala@example.com', 'Ala Kowalska');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const post = async <T>(url: string, payload: unknown): Promise<T> => (await t.app.inject({ method: 'POST', url, headers: t.bearer(ala.token), payload: payload as object })).json<T>();
  agent = (await post<{ agent: AgentDetails }>('/api/agents', { name: 'Builder', permissions: 'full' })).agent;
  shopId = (await post<{ project: { id: Id } }>('/api/projects', { name: 'Shop' })).project.id;
  docsId = (await post<{ project: { id: Id } }>('/api/projects', { name: 'Docs' })).project.id;
  const chat = t.services.chat;
  shopChannel = (await chat.createChannel!({ orgId, userId: ala.user.id, name: 'shop-dev', kind: 'public', projectId: shopId })).id;
  docsChannel = (await chat.createChannel!({ orgId, userId: ala.user.id, name: 'docs-dev', kind: 'public', projectId: docsId })).id;
  openChannel = (await chat.createChannel!({ orgId, userId: ala.user.id, name: 'general-talk', kind: 'public', projectId: null })).id;
  shopTask = task(shopId, 'Checkout bug');
  docsTask = task(docsId, 'API docs');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
});

describe('PLQ-614: agent tools stay inside the run project', () => {
  it('get_task reads only tasks of the run project', async () => {
    const own = await callTool({ projectId: shopId }, 'get_task', { taskId: shopTask.id });
    expect(own.run.projectId).toBe(shopId);
    expect(own.error).toBe(false);
    expect(own.text).toContain('Checkout bug');
    const other = await callTool({ projectId: shopId }, 'get_task', { taskId: docsTask.id });
    expect(other.error).toBe(true);
    expect(other.text).toContain('works in the project \\"Shop\\"');
    expect(other.text).not.toContain('API docs');
  });

  it('update_task changes only tasks of the run project', async () => {
    const other = await callTool({ projectId: shopId }, 'update_task', { taskId: docsTask.id, status: 'done' });
    expect(other.error).toBe(true);
    expect(other.text).toContain('"Shop\\"');
    expect(updated).not.toContain(docsTask.id);
    // the run's own task (taskId from the context) gives the run its project too
    const own = await callTool({ taskId: shopTask.id }, 'update_task', { status: 'in_review' });
    expect(own.run.projectId).toBe(shopId);
    expect(own.error).toBe(false);
    expect(updated).toEqual([shopTask.id]);
  });

  it('create_task creates only in the run project, which is also the default', async () => {
    const other = await callTool({ projectId: shopId }, 'create_task', { title: 'Elsewhere', projectId: docsId });
    expect(other.error).toBe(true);
    expect(other.text).toContain('can create tasks only in that project');
    expect(created.map((c) => c.title)).not.toContain('Elsewhere');
    // a channel run takes the channel's project as the default
    const own = await callTool({ channelId: shopChannel }, 'create_task', { title: 'Follow-up' });
    expect(own.error).toBe(false);
    expect(created.at(-1)).toMatchObject({ title: 'Follow-up', projectId: shopId });
    const same = await callTool({ projectId: shopId }, 'create_task', { title: 'Same project', projectId: shopId });
    expect(same.error).toBe(false);
  });

  it('post_message writes in the own conversation, project channels and channels without a project', async () => {
    const toProject = await callTool({ projectId: shopId }, 'post_message', { body: 'shop update', channelId: shopChannel });
    expect(toProject.error).toBe(false);
    const toOpen = await callTool({ projectId: shopId }, 'post_message', { body: 'open update', channelId: openChannel });
    expect(toOpen.error).toBe(false);
    const toOther = await callTool({ projectId: shopId }, 'post_message', { body: 'docs update', channelId: docsChannel });
    expect(toOther.error).toBe(true);
    expect(toOther.text).toContain('can write only in the conversation the request comes from, in channels of that project');
    expect(await messagesIn(shopChannel)).toContain('shop update');
    expect(await messagesIn(openChannel)).toContain('open update');
    expect(await messagesIn(docsChannel)).not.toContain('docs update');
    // the run's own conversation is always allowed, even when it is a channel of another project
    const own = await callTool({ projectId: shopId, channelId: docsChannel }, 'post_message', { body: 'reply here' });
    expect(own.error).toBe(false);
    const ownById = await callTool({ projectId: shopId, channelId: docsChannel }, 'post_message', { body: 'reply by id', channelId: docsChannel });
    expect(ownById.error).toBe(false);
    expect(await messagesIn(docsChannel)).toEqual(expect.arrayContaining(['reply here', 'reply by id']));
  });

  it('the Dashboard filters runs by the run project column, not only the context', async () => {
    // a channel run has no projectId in its context: the column (from the channel) puts it in Shop
    const channelRun = await callTool({ channelId: shopChannel }, 'get_task', { taskId: shopTask.id });
    expect(channelRun.run.projectId).toBe(shopId);
    const activity = async (projectId: Id) => {
      const res = await t.app.inject({ method: 'GET', url: `/api/dashboard?projectId=${projectId}`, headers: t.bearer(ala.token) });
      expect(res.statusCode).toBe(200);
      return res.json<{ activity: { key: string; projectId: Id | null }[] }>().activity;
    };
    expect(await activity(shopId)).toContainEqual(expect.objectContaining({ key: `agent_run:${channelRun.run.id}`, projectId: shopId }));
    expect((await activity(docsId)).map((a) => a.key)).not.toContain(`agent_run:${channelRun.run.id}`);
  });

  it('a run without a project keeps the old behaviour', async () => {
    const read = await callTool({}, 'get_task', { taskId: docsTask.id });
    expect(read.run.projectId).toBeNull();
    expect(read.error).toBe(false);
    const write = await callTool({}, 'update_task', { taskId: docsTask.id, status: 'done' });
    expect(write.error).toBe(false);
    const make = await callTool({}, 'create_task', { title: 'Anywhere', projectId: docsId });
    expect(make.error).toBe(false);
    const post = await callTool({}, 'post_message', { body: 'free post', channelId: docsChannel });
    expect(post.error).toBe(false);
    expect(await messagesIn(docsChannel)).toContain('free post');
  });
});
