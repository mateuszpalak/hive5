import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workflowDetailSchema, workflowResponseSchema, workflowSaveResponseSchema, type WorkflowGraph } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let token: string;

async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'gate', kind: 'approval', label: 'Approval', position: { x: 0, y: 100 }, config: { mode: 'any', criteria: 'ok', approvers: [] } },
    { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 200 }, config: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'gate' },
    { id: 'e2', source: 'gate', target: 'end', condition: 'approved', label: 'yes' },
  ],
};

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
  token = (await t.login('ala@versions.test', 'Ala')).token;
});

afterAll(async () => {
  await t?.close();
});

describe('workflow versions (PLQ-675)', () => {
  it('saving an identical definition creates no new version, whatever the key order', async () => {
    const id = workflowResponseSchema.parse(await call('POST', '/api/workflows', { name: 'Same', graph })).workflow.id;
    const loaded = workflowDetailSchema.parse(await call('GET', `/api/workflows/${id}`));
    expect(Object.keys(loaded.workflow.graph.nodes[0]!)).not.toEqual(Object.keys(graph.nodes[0]!));

    const resaved = workflowSaveResponseSchema.parse(await call('PUT', `/api/workflows/${id}`, { name: 'Same', graph }));
    expect(resaved.workflow.version).toBe(1);
    const roundTrip = workflowSaveResponseSchema.parse(await call('PUT', `/api/workflows/${id}`, { name: 'Same', graph: loaded.workflow.graph }));
    expect(roundTrip.workflow.version).toBe(1);
    const after = workflowDetailSchema.parse(await call('GET', `/api/workflows/${id}`));
    expect(after.versions.map((v) => v.version)).toEqual([1]);
  });

  it('a real change still creates the next version', async () => {
    const id = workflowResponseSchema.parse(await call('POST', '/api/workflows', { name: 'Changed', graph })).workflow.id;
    const moved: WorkflowGraph = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'end' ? { ...n, position: { x: 40, y: 200 } } : n)) };
    const saved = workflowSaveResponseSchema.parse(await call('PUT', `/api/workflows/${id}`, { name: 'Changed', graph: moved }));
    expect(saved.workflow.version).toBe(2);
    const renamedOnly = workflowSaveResponseSchema.parse(await call('PUT', `/api/workflows/${id}`, { name: 'Renamed', graph: moved }));
    expect(renamedOnly.workflow.version).toBe(2);
    expect(renamedOnly.workflow.name).toBe('Renamed');
  });
});
