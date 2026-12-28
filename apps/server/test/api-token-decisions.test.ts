import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDetails, AuthTokenResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Call {
  method: Method;
  url: string;
  payload?: object;
}

const id = '00000000-0000-4000-8000-000000000001';
const DECISION = 'decisionPersonInAppOnly';
const AUTONOMY = 'autonomyPersonInAppOnly';

const humanDecisions: Call[] = [
  { method: 'POST', url: `/api/agents/approvals/${id}`, payload: { decision: 'approve' } },
  { method: 'POST', url: `/api/agents/approvals/${id}`, payload: { decision: 'approve', rule: { key: 'tool:Bash', scope: 'agent' } } },
  { method: 'POST', url: `/api/agents/limit-pauses/${id}/decide`, payload: { action: 'continue' } },
  { method: 'POST', url: `/api/agents/proposals/${id}/decide`, payload: { decision: 'accept' } },
  { method: 'POST', url: `/api/agents/action-proposals/${id}/accept` },
  { method: 'POST', url: `/api/agents/action-proposals/${id}/dismiss` },
  { method: 'POST', url: `/api/agents/worktree-cleanups/${id}/remove` },
  { method: 'POST', url: `/api/agents/worktree-cleanups/${id}/keep` },
  { method: 'POST', url: `/api/workflows/runs/${id}/approvals/gate`, payload: { decision: 'approve' } },
  { method: 'POST', url: `/api/workflows/runs/${id}/approvals/gate/criteria`, payload: { itemId: 'c1', checked: true } },
  { method: 'POST', url: `/api/workflows/runs/${id}/steps/step/complete`, payload: {} },
  { method: 'POST', url: `/api/workflows/runs/${id}/steps/step/review`, payload: { decision: 'accept' } },
  { method: 'POST', url: `/api/workflows/runs/${id}/steps/step/choose`, payload: { key: 'A' } },
  { method: 'POST', url: `/api/workflows/runs/${id}/steps/step/skip-reviewer`, payload: { index: 0 } },
  { method: 'POST', url: `/api/workflows/runs/${id}/steps/step/retry-payer`, payload: {} },
  { method: 'POST', url: `/api/workflows/deploy-checks/${id}/fix-task` },
  { method: 'POST', url: `/api/workflows/deploy-checks/${id}/dismiss` },
  { method: 'POST', url: `/api/chat/messages/${id}/choice`, payload: { keys: ['A'] } },
  { method: 'POST', url: `/api/team/handoffs/${id}/decide`, payload: { decision: 'accept' } },
  { method: 'POST', url: `/api/knowledge/memories/${id}/resolve`, payload: { choice: 'team' } },
];

const autonomyChanges = (orgId: Id, agentId: Id): Call[] => [
  { method: 'PUT', url: '/api/agents/autonomy', payload: { scope: 'org', scopeId: orgId, level: 'auto' } },
  { method: 'PUT', url: '/api/agents/chain-settings', payload: {} },
  { method: 'DELETE', url: `/api/agents/stop-rules/${id}` },
  { method: 'PUT', url: '/api/agents/worktree-cleanups/settings', payload: { onMerge: 'auto' } },
  { method: 'PUT', url: '/api/agents/egress', payload: { enforced: false } },
  { method: 'PUT', url: `/api/agents/egress/projects/${id}`, payload: {} },
  { method: 'DELETE', url: `/api/agents/egress/projects/${id}` },
  { method: 'PUT', url: `/api/agents/plan-first/channels/${id}`, payload: { planFirst: false } },
  { method: 'POST', url: `/api/agents/${agentId}/runs`, payload: { prompt: 'hi', autonomyLevel: 'full' } },
  { method: 'PATCH', url: `/api/agents/${agentId}`, payload: { permissions: 'full' } },
  { method: 'PATCH', url: `/api/agents/${agentId}`, payload: { planFirst: false } },
  { method: 'PATCH', url: `/api/agents/${agentId}`, payload: { network: { mode: 'full' } } },
  { method: 'POST', url: '/api/agents', payload: { name: 'Wide', permissions: 'full' } },
  { method: 'PUT', url: '/api/workflows/gate-rules/org', payload: { rules: {} } },
  { method: 'PUT', url: `/api/workflows/gate-rules/projects/${id}`, payload: { rules: {} } },
  { method: 'DELETE', url: `/api/workflows/gate-rules/projects/${id}` },
];

let t: TestApp;
let owner: AuthTokenResponse;
let apiToken: string;
let orgId: Id;
let agent: AgentDetails;

const send = (token: string, call: Call) =>
  t.app.inject({ method: call.method, url: call.url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(call.payload ? { payload: call.payload } : {}) });
const keyOf = (body: string) => (body ? (JSON.parse(body) as { error?: { key?: string } }).error?.key : undefined);

describe('a personal API token cannot decide for a person (D151)', () => {
  beforeAll(async () => {
    t = await createTestApp({ modules: ['chat', 'agents', 'tasks', 'workflows', 'team', 'knowledge'] });
    owner = await t.login('owner@example.com', 'Owner');
    orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
    apiToken = (await t.auth.createApiToken(owner.user.id, 'script')).token;
    const created = await send(owner.token, { method: 'POST', url: '/api/agents', payload: { name: 'Helper' } });
    expect(created.statusCode, created.body).toBe(201);
    agent = (created.json() as { agent: AgentDetails }).agent;
    await t.db`UPDATE agents SET plan_first = true WHERE id = ${agent.id}`;
  });
  afterAll(() => t.close());

  it.each(humanDecisions)('$method $url records a human decision', async (call) => {
    const refused = await send(apiToken, call);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(keyOf(refused.body)).toBe(DECISION);
    const inApp = await send(owner.token, call);
    expect(keyOf(inApp.body)).not.toBe(DECISION);
  });

  it('routes that widen autonomy', async () => {
    for (const call of autonomyChanges(orgId, agent.id)) {
      const refused = await send(apiToken, call);
      expect(refused.statusCode, `${call.method} ${call.url}: ${refused.body}`).toBe(403);
      expect(keyOf(refused.body), call.url).toBe(AUTONOMY);
    }
  });

  it('merging a pull request, before anything else is checked', async () => {
    const call: Call = { method: 'POST', url: `/api/workflows/runs/${id}/pull-requests/${id}/merge`, payload: { headSha: 'a'.repeat(40), method: 'squash' } };
    expect(keyOf((await send(apiToken, call)).body)).toBe('mergePersonInAppOnly');
    expect((await send(owner.token, call)).statusCode).toBe(404);
  });

  it('chain brakes', async () => {
    const [channel] = await t.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${orgId} LIMIT 1`;
    expect(channel).toBeDefined();
    const call: Call = { method: 'POST', url: `/api/agents/chain-brakes/${id}/decide`, payload: { action: 'continue' } };
    expect(keyOf((await send(apiToken, call)).body)).toBe(DECISION);
  });

  it('removing an approval gate from a workflow, also as an admin', async () => {
    const graph = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', config: {} },
        { id: 'gate', kind: 'approval', label: 'Approve', config: { approvers: [owner.user.id], mode: 'any' } },
        { id: 'end', kind: 'end', label: 'End', config: {} },
      ],
      edges: [
        { id: 'a', source: 'start', target: 'gate' },
        { id: 'b', source: 'gate', target: 'end' },
      ],
    };
    const created = await send(owner.token, { method: 'POST', url: '/api/workflows', payload: { name: 'Release', graph } });
    expect(created.statusCode, created.body).toBe(201);
    const url = `/api/workflows/${(created.json() as { workflow: { id: Id } }).workflow.id}`;
    const withoutGate = { nodes: graph.nodes.filter((n) => n.id !== 'gate'), edges: [{ id: 'a', source: 'start', target: 'end' }] };
    const refused = await send(apiToken, { method: 'PUT', url, payload: { graph: withoutGate } });
    expect(refused.statusCode).toBe(403);
    expect(keyOf(refused.body)).toBe(AUTONOMY);
    expect((await send(apiToken, { method: 'PUT', url, payload: { name: 'Release 2', graph } })).statusCode).toBe(200);
    expect((await send(owner.token, { method: 'PUT', url, payload: { graph: withoutGate } })).statusCode).toBe(200);
  });

  it('still reads, starts plain work and narrows an agent', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/agents/approvals', headers: { ...t.bearer(apiToken), 'x-hive-org': orgId } })).statusCode).toBe(200);
    expect((await send(apiToken, { method: 'PATCH', url: `/api/agents/${agent.id}`, payload: { role: 'Reviewer', permissions: 'read_only' } })).statusCode).toBe(200);
    expect((await send(apiToken, { method: 'POST', url: '/api/agents', payload: { name: 'Careful' } })).statusCode).toBe(201);
    expect((await send(owner.token, { method: 'PATCH', url: `/api/agents/${agent.id}`, payload: { permissions: 'full' } })).statusCode).toBe(200);
  });
});
