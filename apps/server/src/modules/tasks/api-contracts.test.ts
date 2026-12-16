import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  taskAssignAgentResponseSchema,
  taskAssigneesResponseSchema,
  taskBoardResponseSchema,
  taskCommentResponseSchema,
  taskDetailResponseSchema,
  taskLinearStatusResponseSchema,
  taskResponseSchema,
  taskRunWorkflowResponseSchema,
  tasksListResponseSchema,
  taskWorkflowFallbackResponseSchema,
  taskWorkflowOptionsResponseSchema,
  type Agent,
  type AgentRunResult,
  type AgentsService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let token: string;
let orgId: string;
let projectId: string;
const agentId = randomUUID();

function agent(): Agent {
  const now = new Date().toISOString();
  return {
    id: agentId,
    orgId,
    slug: 'implementer',
    name: 'Implementer',
    avatar: null,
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
    createdAt: now,
    updatedAt: now,
  };
}

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['tasks', 'workflows', 'integrations-linear'] });
  const a = await t.login('ala@contracts.test', 'Ala');
  token = a.token;
  orgId = ((await call('GET', '/api/me')) as { orgs: { id: string }[] }).orgs[0]!.id;
  projectId = ((await call('POST', '/api/projects', { name: 'Contracts' })) as { project: { id: string } }).project.id;
  t.services.provide('agents', {
    runAgent: async (id: string) => ({
      runId: randomUUID(),
      agentId: id,
      events: (async function* () {})(),
      onEvent: () => () => {},
      done: new Promise<AgentRunResult>(() => {}),
      cancel: async () => {},
    }),
    getAgent: async (id: string) => (id === agentId ? agent() : null),
    getAgentBySlug: async () => null,
    listAgents: async () => [agent()],
    getRun: async () => null,
  } as unknown as AgentsService);
});

afterAll(async () => {
  await t?.close();
});

describe('tasks responses match the web contracts (PLQ-643 plan row 3.6)', () => {
  it('board, tasks, detail and comments', async () => {
    const created = await call('POST', '/api/tasks', { projectId, title: 'Contract task', labels: ['api'], links: [{ kind: 'url', url: 'https://example.com', title: 'Spec' }] });
    expectContract(taskResponseSchema, created);
    const task = taskResponseSchema.parse(created).task;
    expectContract(taskResponseSchema, await call('PATCH', `/api/tasks/${task.id}`, { priority: 'high', dueAt: '2027-01-01T00:00:00.000Z' }));
    expectContract(taskResponseSchema, await call('POST', `/api/tasks/${task.id}/move`, { status: 'todo', index: 0 }));
    expectContract(taskCommentResponseSchema, await call('POST', `/api/tasks/${task.id}/comments`, { body: 'First comment' }));
    expectContract(taskBoardResponseSchema, await call('GET', `/api/tasks/projects/${projectId}/board`));
    expectContract(taskBoardResponseSchema, await call('GET', `/api/tasks/projects/${projectId}/board?board=all`));
    const list = await call('GET', `/api/tasks/projects/${projectId}/tasks?q=Contract&limit=5`);
    expectContract(tasksListResponseSchema, list);
    expect(tasksListResponseSchema.parse(list).tasks.length).toBe(1);
    const detail = await call('GET', `/api/tasks/${task.id}`);
    expectContract(taskDetailResponseSchema, detail);
    expect(taskDetailResponseSchema.parse(detail).activity.length).toBeGreaterThan(0);
  });

  it('rejects task links that are not http or https', async () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd']) {
      const res = await t.app.inject({ method: 'POST', url: '/api/tasks', headers: t.bearer(token), payload: { projectId, title: 'Bad link', links: [{ kind: 'url', url }] } });
      expect(res.statusCode, url).toBe(400);
    }
  });

  it('pickers, agent assignment, workflows and Linear status', async () => {
    expectContract(taskAssigneesResponseSchema, await call('GET', '/api/tasks/assignees'));
    const task = taskResponseSchema.parse(await call('POST', '/api/tasks', { projectId, title: 'Agent task' })).task;
    expectContract(taskAssignAgentResponseSchema, await call('POST', `/api/tasks/${task.id}/assign-agent`, { agentId, run: false }));
    const wf = (await call('POST', '/api/workflows', { name: 'Feature', templateId: 'feature-delivery' })) as { workflow: { id: string } };
    expectContract(taskWorkflowOptionsResponseSchema, await call('GET', '/api/tasks/workflows'));
    expectContract(taskWorkflowOptionsResponseSchema, await call('GET', `/api/tasks/workflows?projectId=${projectId}`));
    expectContract(taskWorkflowFallbackResponseSchema, await call('GET', '/api/workflows'));
    expectContract(taskRunWorkflowResponseSchema, await call('POST', `/api/tasks/${task.id}/run-workflow`, { workflowId: wf.workflow.id }));
    expectContract(taskLinearStatusResponseSchema, await call('GET', '/api/tasks/linear/status'));
  });
});
