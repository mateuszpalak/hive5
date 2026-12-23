import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id, Task, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef, AutomationRunRecord } from './types.ts';

let t: TestApp;
let token: string;
let orgId: Id;
let projectId: Id;
let workflowId: Id;

const issuePayload = (n: number) => ({
  action: 'create',
  type: 'Issue',
  data: { id: `lin-${n}`, identifier: `ENG-${n}`, title: `Dark mode ${n}`, description: `Users want dark mode ${n}` },
  issue: { id: `lin-${n}`, identifier: `ENG-${n}`, title: `Dark mode ${n}`, url: `https://linear.app/acme/issue/ENG-${n}`, state: 'Todo' },
  external: { kind: 'linear', id: `ENG-${n}`, url: `https://linear.app/acme/issue/ENG-${n}` },
  dedupeKey: `linear:issue:lin-${n}:create`,
});

async function api<T = unknown>(method: 'GET' | 'POST', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAutomation(actions: unknown[]): Promise<AutomationDef> {
  const res = await api<{ automation: AutomationDef }>('POST', '/api/automations', {
    name: 'Linear to delivery',
    projectId,
    trigger: { kind: 'webhook', source: 'linear', event: 'issue.created' },
    actions,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.automation;
}

async function fire(n: number): Promise<void> {
  await t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'linear', event: 'issue.created', payload: issuePayload(n) });
  await automationsInternals(t.services.automations)!.engine.idle();
}

async function runsOf(id: Id): Promise<AutomationRunRecord[]> {
  return (await api<{ runs: AutomationRunRecord[] }>('GET', `/api/automations/${id}/runs`)).body.runs;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents', 'apps', 'automations', 'chat', 'knowledge', 'marketplace', 'tasks', 'workflows'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const owner = await t.login('owner@example.com', 'Ola');
  token = owner.token;
  orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  projectId = (await api<{ project: { id: Id } }>('POST', '/api/projects', { name: 'Web' })).body.project.id;
  const graph = {
    nodes: [
      { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      { id: 'prd', kind: 'agent', label: 'PRD', position: { x: 0, y: 0 }, config: { agentSlug: 'pm', instruction: 'Prepare a PRD for "{{task.title}}":\n{{task.description}}' } },
      { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'prd' },
      { id: 'b', source: 'prd', target: 'end' },
    ],
  };
  const wf = await api<{ workflow: { id: Id; needsTask: boolean } }>('POST', '/api/workflows', { name: 'Feature delivery', graph });
  expect(wf.status, JSON.stringify(wf.body)).toBe(201);
  expect(wf.body.workflow.needsTask).toBe(true);
  workflowId = wf.body.workflow.id;
});

afterAll(() => t?.close());

describe('PLQ-680: Run workflow without a task (D104)', () => {
  it('lists needsTask in the editor options', async () => {
    const options = await api<{ workflows: { id: Id; needsTask: boolean }[] }>('GET', '/api/automations/options');
    expect(options.body.workflows.find((w) => w.id === workflowId)?.needsTask).toBe(true);
  });

  it('offers a private channel only to its members', async () => {
    expect((await api('POST', '/api/chat/channels', { name: 'board-secret', kind: 'private' })).status).toBe(201);
    expect((await api('POST', '/api/chat/channels', { name: 'open-topic', kind: 'public' })).status).toBe(201);
    const other = await t.login('other@example.com', 'Olek');
    const namesFor = async (as: string) =>
      (await t.app.inject({ url: '/api/automations/options', headers: { ...t.bearer(as), 'x-hive-org': orgId } })).json<{ channels: { name: string }[] }>().channels.map((c) => c.name);
    expect(await namesFor(token)).toEqual(expect.arrayContaining(['board-secret', 'open-topic']));
    expect(await namesFor(other.token)).toContain('open-topic');
    expect(await namesFor(other.token)).not.toContain('board-secret');
  });

  it('fails the Run workflow action at once with a clear error and starts no workflow run', async () => {
    const a = await createAutomation([{ id: 'workflow', kind: 'run_workflow', workflowId }]);
    await fire(1);
    const [run] = await runsOf(a.id);
    expect(run?.status).toBe('failed');
    expect(run?.steps[0]).toMatchObject({ kind: 'run_workflow', status: 'failed', error: 'This workflow needs a task. Add "Create task" before "Run workflow" in the automation.' });
    expect(run?.error).toContain('needs a task');
    expect(await t.services.workflows.listRuns({ orgId, workflowId })).toHaveLength(0);
  });

  it('starts the workflow for the task that Create task made first', async () => {
    const a = await createAutomation([
      {
        id: 'task',
        kind: 'create_task',
        projectId,
        title: '{{trigger.payload.issue.identifier}}: {{trigger.payload.issue.title}}',
        description: '{{trigger.payload.data.description}}\n\nLinear: {{trigger.payload.issue.url}}',
        dedupeKey: 'linear:{{trigger.payload.data.id}}',
      },
      { id: 'workflow', kind: 'run_workflow', workflowId, taskId: '{{actions.task.task.id}}' },
    ]);
    await fire(2);
    const [run] = await runsOf(a.id);
    expect(run?.status, JSON.stringify(run?.steps)).toBe('succeeded');
    const taskId = (run?.steps[0]?.output as { task: { id: Id } }).task.id;
    const task = (await t.services.tasks.getTask(taskId)) as Task;
    expect(task.title).toBe('ENG-2: Dark mode 2');
    expect(task.description).toBe('Users want dark mode 2\n\nLinear: https://linear.app/acme/issue/ENG-2');
    const started: WorkflowRun[] = await t.services.workflows.listRuns({ orgId, workflowId });
    expect(started.map((r) => r.taskId)).toEqual([taskId]);
  });
});
