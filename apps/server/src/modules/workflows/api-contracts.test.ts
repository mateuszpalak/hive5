import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  workflowCatalogSchema,
  workflowDetailSchema,
  workflowGateRulesResponseSchema,
  workflowGateRulesRowResponseSchema,
  workflowIssuesResponseSchema,
  workflowListResponseSchema,
  workflowPendingApprovalsResponseSchema,
  workflowProjectTasksResponseSchema,
  workflowProvidersResponseSchema,
  workflowResponseSchema,
  workflowRunDetailSchema,
  workflowRunResponseSchema,
  workflowRunsResponseSchema,
  workflowSaveResponseSchema,
  workflowTaskGateCardsResponseSchema,
  workflowTemplatesResponseSchema,
  workflowVersionResponseSchema,
  type JsonObject,
  type WorkflowGraph,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { writeFakePlugins } from '../../../test/fake-provider.ts';

let t: TestApp;
let token: string;
let otherToken: string;
let userId: string;
let projectId: string;
let pluginsDir: string;

const node = (id: string, kind: 'start' | 'approval' | 'end', config: JsonObject = {}) => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });

async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, as = token): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(as), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

async function waitForStatus(runId: string, status: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await t.bus.idle();
    const d = workflowRunDetailSchema.parse(await call('GET', `/api/workflows/runs/${runId}`));
    if (d.run.status === status) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`run ${runId} did not reach ${status}`);
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['workflows', 'agents', 'tasks'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  const ala = await t.login('ala@contracts.test', 'Ala');
  token = ala.token;
  userId = ala.user.id;
  otherToken = (await t.login('bob@contracts.test', 'Bob')).token;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(token), payload: { name: 'Contracts' } });
  projectId = p.json().project.id;
});

afterAll(async () => {
  await t?.close();
  if (pluginsDir) await rm(pluginsDir, { recursive: true, force: true });
});

describe('workflows responses match the web contracts (PLQ-643 plan row 3.6)', () => {
  it('definitions, versions, templates, catalog and providers', async () => {
    const graph: WorkflowGraph = {
      nodes: [node('start', 'start'), node('gate', 'approval', { approvers: [userId] }), node('end', 'end')],
      edges: [
        { id: 'a', source: 'start', target: 'gate' },
        { id: 'b', source: 'gate', target: 'end' },
      ],
    };
    const created = await call('POST', '/api/workflows', { name: 'Kontrakt', projectId, graph });
    expectContract(workflowResponseSchema, created);
    const id = workflowResponseSchema.parse(created).workflow.id;
    expectContract(workflowSaveResponseSchema, await call('PUT', `/api/workflows/${id}`, { name: 'Kontrakt 2', graph, note: 'rename' }));
    expectContract(workflowResponseSchema, await call('PUT', `/api/workflows/${id}/long-flow`, { longFlow: { mode: 'ask' } }));
    expectContract(workflowResponseSchema, await call('PUT', `/api/workflows/${id}/run-where`, { runWhere: null }));
    expectContract(workflowListResponseSchema, await call('GET', '/api/workflows'));
    expectContract(workflowDetailSchema, await call('GET', `/api/workflows/${id}`));
    expectContract(workflowVersionResponseSchema, await call('GET', `/api/workflows/${id}/versions/1`));
    expectContract(workflowResponseSchema, await call('POST', `/api/workflows/${id}/duplicate`, {}));
    expectContract(workflowIssuesResponseSchema, await call('POST', '/api/workflows/validate', { graph: { nodes: [], edges: [] } }));
    expectContract(workflowTemplatesResponseSchema, await call('GET', '/api/workflows/templates'));
    expectContract(workflowCatalogSchema, await call('GET', '/api/workflows/catalog'));
    expectContract(workflowProvidersResponseSchema, await call('GET', '/api/agents/providers'));
  });

  it('runs, approvals, gates and tasks', async () => {
    const task = await call('POST', '/api/tasks', { projectId, title: 'Contract task' });
    const taskId = (task as { task: { id: string } }).task.id;
    expectContract(workflowProjectTasksResponseSchema, await call('GET', `/api/workflows/tasks?projectId=${projectId}`));
    const graph: WorkflowGraph = {
      nodes: [node('start', 'start'), node('gate', 'approval', { approvers: [userId] }), node('end', 'end')],
      edges: [
        { id: 'a', source: 'start', target: 'gate' },
        { id: 'b', source: 'gate', target: 'end' },
      ],
    };
    const wf = workflowResponseSchema.parse(await call('POST', '/api/workflows', { name: 'Gate', projectId, graph })).workflow;
    const started = await call('POST', `/api/workflows/${wf.id}/runs`, { projectId, taskId, context: {} });
    expectContract(workflowRunResponseSchema, started);
    const runId = workflowRunResponseSchema.parse(started).run.id;
    await waitForStatus(runId, 'blocked');
    expectContract(workflowRunsResponseSchema, await call('GET', '/api/workflows/runs'));
    expectContract(workflowRunsResponseSchema, await call('GET', '/api/workflows/runs', undefined, otherToken));
    expectContract(workflowRunDetailSchema, await call('GET', `/api/workflows/runs/${runId}`));
    expectContract(workflowRunDetailSchema, await call('GET', `/api/workflows/runs/${runId}`, undefined, otherToken));
    expectContract(workflowPendingApprovalsResponseSchema, await call('GET', '/api/workflows/approvals/pending'));
    expectContract(workflowTaskGateCardsResponseSchema, await call('GET', `/api/workflows/gates?taskId=${taskId}`));
    expectContract(workflowRunDetailSchema, await call('POST', `/api/workflows/runs/${runId}/approvals/gate`, { decision: 'approve' }));
    const second = workflowRunResponseSchema.parse(await call('POST', `/api/workflows/${wf.id}/runs`, {})).run.id;
    await waitForStatus(second, 'blocked');
    expectContract(workflowRunDetailSchema, await call('POST', `/api/workflows/runs/${second}/cancel`, {}));
  });

  it('gate rules', async () => {
    expectContract(workflowGateRulesRowResponseSchema, await call('PUT', '/api/workflows/gate-rules/org', { rules: { minApprovals: 1 } }));
    expectContract(workflowGateRulesRowResponseSchema, await call('PUT', `/api/workflows/gate-rules/projects/${projectId}`, { rules: { independentReview: true } }));
    expectContract(workflowGateRulesResponseSchema, await call('GET', '/api/workflows/gate-rules'));
  });
});
