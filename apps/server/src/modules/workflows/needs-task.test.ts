import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentsService, ChatService, Id, TasksService, WorkflowGraph, WorkflowNode, WorkflowNodeKind, WorkflowRun } from '@hive/contracts';
import { workflowNeedsTask } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { workflowsInternals } from './index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from './test-fakes.ts';

let t: TestApp;
let owner: { token: string; id: Id };
let orgId: Id;
let projectId: Id;
let tasks: FakeTasks;
const agents = new FakeAgents();

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const linear = (instruction: string): WorkflowGraph => ({
  nodes: [n('start', 'start'), n('prd', 'agent', { agentSlug: 'pm', instruction }), n('end', 'end')],
  edges: [
    { id: 'a', source: 'start', target: 'prd' },
    { id: 'b', source: 'prd', target: 'end' },
  ],
});

async function createWorkflow(graph: WorkflowGraph): Promise<{ id: Id; needsTask: boolean }> {
  const res = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(owner.token), payload: { name: 'Feature delivery', graph } });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { workflow: { id: Id; needsTask: boolean } }).workflow;
}

async function settled(runId: Id): Promise<WorkflowRun> {
  const engine = workflowsInternals.get(t.services)!.engine;
  for (let i = 0; i < 300; i++) {
    await engine.idle();
    const run = await t.services.workflows.getRun(runId);
    if (run && ['succeeded', 'failed', 'cancelled', 'blocked'].includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('run did not settle');
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  tasks = new FakeTasks(t.bus);
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', tasks as unknown as TasksService);
  const a = await t.login('ala@example.com', 'Ala');
  owner = { token: a.token, id: a.user.id };
  const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(owner.token) })).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Hive5' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
  agents.add(agentFixture(orgId, 'pm', 'PM'), (opts) => ({ result: `PRD for ${opts.prompt.split('\n')[0]}` }));
});

afterAll(() => t.close());

describe('PLQ-680: a workflow that reads the task needs one (D104)', () => {
  it('derives needsTask from the step templates and exposes it on the definition, the list and the service', async () => {
    expect(workflowNeedsTask(linear('Prepare a PRD for "{{task.title}}"'))).toBe(true);
    const needing = await createWorkflow(linear('Prepare a PRD for "{{task.title}}":\n{{task.description}}'));
    const plain = await createWorkflow(linear('Summarize {{inputs.topic}} for {{project.name}}'));
    expect(needing.needsTask).toBe(true);
    expect(plain.needsTask).toBe(false);
    const list = (await t.app.inject({ method: 'GET', url: '/api/workflows', headers: t.bearer(owner.token) })).json() as { workflows: { id: Id; needsTask: boolean }[] };
    expect(list.workflows.find((w) => w.id === needing.id)?.needsTask).toBe(true);
    const summaries = await t.services.workflows.listDefinitions(orgId);
    expect(summaries.find((w) => w.id === needing.id)?.needsTask).toBe(true);
    expect(summaries.find((w) => w.id === plain.id)?.needsTask).toBe(false);
  });

  it('refuses a start without a task at once, for the API and for an automation, before any agent runs', async () => {
    const { id } = await createWorkflow(linear('Prepare a PRD for "{{task.title}}"'));
    const calls = agents.callsFor('pm').length;
    const res = await t.app.inject({ method: 'POST', url: `/api/workflows/${id}/runs`, headers: t.bearer(owner.token), payload: {} });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { message: string } }).error.message).toBe('This workflow needs a task. Start it from a task.');
    await expect(
      t.services.workflows.startRun({
        workflowId: id,
        orgId,
        startedBy: { kind: 'user', id: owner.id },
        provenance: { kind: 'webhook', sourceId: 'automation:00000000-0000-4000-8000-000000000001', onBehalfOfOwner: false },
        context: {},
      }),
    ).rejects.toThrow('This workflow needs a task. Add "Create task" before "Run workflow" in the automation.');
    await expect(t.services.workflows.startRun({ workflowId: id, orgId, startedBy: { kind: 'system' }, provenance: { kind: 'schedule', onBehalfOfOwner: false } })).rejects.toThrow(/needs a task/);
    expect(agents.callsFor('pm')).toHaveLength(calls);
    const runs = await t.services.workflows.listRuns({ orgId, workflowId: id });
    expect(runs).toHaveLength(0);
  });

  it('starts the same workflow with a task, and starts a workflow without task references with none', async () => {
    const { id } = await createWorkflow(linear('Prepare a PRD for "{{task.title}}"'));
    const task = await tasks.createTask({ orgId, projectId, title: 'Dark mode' }, { kind: 'user', id: owner.id });
    const run = await t.services.workflows.startRun({ workflowId: id, orgId, taskId: task.id, startedBy: { kind: 'user', id: owner.id } });
    expect((await settled(run.id)).status).toBe('succeeded');
    expect(agents.callsFor('pm').at(-1)!.options.prompt).toContain('Prepare a PRD for "Dark mode"');

    const plain = await createWorkflow(linear('Summarize {{inputs.topic | default:"the week"}}'));
    const free = await t.services.workflows.startRun({ workflowId: plain.id, orgId, startedBy: { kind: 'user', id: owner.id } });
    expect((await settled(free.id)).status).toBe('succeeded');
  });
});
