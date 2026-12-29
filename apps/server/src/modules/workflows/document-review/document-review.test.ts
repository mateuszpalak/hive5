import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { documentReviewResponseSchema, type AgentsService, type ChatService, type DocumentReview, type Id, type TasksService, type WorkflowGraph, type WorkflowNode } from '@hive/contracts';
import { FakeRunners } from '../../../../test/fake-runners.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from '../test-fakes.ts';

const FIRST = [
  '| ID | Requirement |',
  '|---|---|',
  '| R-1 | An invoice in English |',
  '| R-2 | An invoice in German |',
  '',
  '- **AC-1 (R-1)**: Berlin gets both files',
  '',
  '## Open questions',
  '- **Q-1**: Who picks the language?',
  '  - The country (suggested)',
  '  - The customer',
].join('\n');
const SECOND = FIRST.replace('| R-2 | An invoice in German |', '| R-3 | The same number on both |').replace('both files', 'both files by e-mail');

interface Person {
  token: string;
  id: Id;
}

let t: TestApp;
let owner: Person;
let colleague: Person;
let outsider: Person;
let projectId: Id;
let planInstruction: string;
let prds: string[];
const agents = new FakeAgents();

const engine = () => workflowsInternals.get(t.services)!.engine;
const call = (method: 'GET' | 'POST', url: string, as: Person, payload?: object) => t.app.inject({ method, url, headers: t.bearer(as.token), ...(payload ? { payload } : {}) });
const node = (id: string, kind: WorkflowNode['kind'], config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });

const graph = (type: string): WorkflowGraph => ({
  nodes: [
    node('start', 'start'),
    node('requirements', 'agent', { agentSlug: 'pm', instruction: 'Write', workspace: 'none', artifact: { key: 'prd', type, title: 'PRD: invoices' } }),
    node('gate_requirements', 'approval', { approvers: 'starter', criteria: 'ok', requiredArtifacts: ['prd'] }),
    node('plan', 'agent', { agentSlug: 'planner', instruction: planInstruction, workspace: 'none', artifact: { key: 'plan', type: 'adr', title: 'Plan' } }),
    node('gate_plan', 'approval', { approvers: 'starter', criteria: 'ok', requiredArtifacts: ['plan'] }),
    node('end', 'end'),
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'requirements' },
    { id: 'e2', source: 'requirements', target: 'gate_requirements' },
    { id: 'e3', source: 'gate_requirements', target: 'plan', condition: 'approve' },
    { id: 'e4', source: 'gate_requirements', target: 'requirements', condition: 'reject' },
    { id: 'e5', source: 'plan', target: 'gate_plan' },
    { id: 'e6', source: 'gate_plan', target: 'end', condition: 'approve' },
  ],
});

async function waitAt(runId: Id, nodeId: string, attempt = 1): Promise<void> {
  await expect
    .poll(
      async () => {
        await engine().idle();
        const run = await t.services.workflows.getRun(runId);
        return run?.steps.some((s) => s.nodeId === nodeId && s.attempt === attempt && s.status === 'blocked');
      },
      { timeout: 5000 },
    )
    .toBe(true);
}

async function startRun(type = 'prd'): Promise<Id> {
  const created = await call('POST', '/api/workflows', owner, { name: 'Delivery', graph: graph(type), projectId });
  expect(created.statusCode, created.body).toBe(201);
  const started = await call('POST', `/api/workflows/${created.json().workflow.id}/runs`, owner, { projectId });
  expect(started.statusCode, started.body).toBe(201);
  const runId: Id = started.json().run.id;
  await waitAt(runId, 'gate_requirements');
  return runId;
}

const documentUrl = (runId: Id, gate = 'gate_requirements') => `/api/workflows/runs/${runId}/approvals/${gate}/document`;

async function reviewOf(runId: Id, gate?: string): Promise<DocumentReview | null> {
  const res = await call('GET', documentUrl(runId, gate), owner);
  expect(res.statusCode, res.body).toBe(200);
  return documentReviewResponseSchema.parse(res.json()).review;
}

async function decide(runId: Id, decision: 'approve' | 'reject', comment: string): Promise<void> {
  const res = await call('POST', `/api/workflows/runs/${runId}/approvals/gate_requirements`, owner, { decision, comment });
  expect(res.statusCode, res.body).toBe(200);
}

beforeAll(async () => {
  const file = JSON.parse(await readFile(new URL('../../../../../../catalog/workflows/feature-delivery/0.1.2/workflow.json', import.meta.url), 'utf8')) as {
    nodes: { id: string; data: { instruction?: string } }[];
  };
  planInstruction = file.nodes.find((n) => n.id === 'plan')!.data.instruction!.replaceAll('{{task.title}}', 'Invoices');
  t = await createTestApp({ modules: ['workflows'], env: {} });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  const person = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@document.test`, name);
    return { token: s.token, id: s.user.id };
  };
  owner = await person('ola');
  colleague = await person('cezary');
  outsider = await person('zenon');
  const { orgs } = (await call('GET', '/api/orgs', owner)).json() as { orgs: { id: Id }[] };
  const orgId = orgs[0]!.id;
  await t.db`DELETE FROM org_members WHERE org_id = ${orgId} AND user_id = ${outsider.id}`;
  projectId = (await call('POST', '/api/projects', owner, { name: 'Shop' })).json().project.id;
  const runners = new FakeRunners();
  runners.add(owner.id, orgId);
  t.services.provide('runners', runners.service());
  agents.add(agentFixture(orgId, 'pm', 'PM'), () => ({ result: prds.length > 1 ? prds.shift()! : prds[0]! }));
  agents.add(agentFixture(orgId, 'planner', 'Planner'), () => ({ result: 'The plan' }));
});

afterAll(() => t.close());

beforeEach(() => {
  prds = [FIRST, SECOND];
});

describe('the review of a requirements document at its gate', () => {
  it('shows questions and criteria first, then what changed after the document was sent back', async () => {
    const runId = await startRun();
    expect(await reviewOf(runId)).toMatchObject({
      title: 'PRD: invoices',
      version: 1,
      since: null,
      questions: [
        {
          id: 'Q-1',
          options: [
            { text: 'The country', suggested: true },
            { text: 'The customer', suggested: false },
          ],
        },
      ],
      criteria: [{ id: 'AC-1', text: 'Berlin gets both files' }],
      body: FIRST,
    });

    await decide(runId, 'reject', 'German later, please');
    await waitAt(runId, 'gate_requirements', 2);
    const second = await reviewOf(runId);
    expect(second).toMatchObject({ version: 2, since: { version: 1, decision: 'reject', comment: 'German later, please' } });
    expect(second!.since!.changes.map((c) => [c.kind, c.id])).toEqual([
      ['added', 'R-3'],
      ['changed', 'AC-1'],
      ['removed', 'R-2'],
    ]);
  });

  it('gives the answers of the approval to the planning step of the catalog workflow, and closes the review', async () => {
    const runId = await startRun();
    const before = agents.callsFor('planner').length;
    await decide(runId, 'approve', 'Q-1 Who picks the language?\nAnswer: The customer');
    await waitAt(runId, 'gate_plan');
    const prompt = agents.callsFor('planner')[before]!.options.prompt;
    expect(prompt).toContain('Answer: The customer');
    expect(prompt).not.toContain('{{');
    expect(await reviewOf(runId)).toBeNull();
    expect(await reviewOf(runId, 'gate_plan')).toBeNull();
  });

  it('is only for a requirements document', async () => {
    expect(await reviewOf(await startRun('note'))).toBeNull();
  });

  it('is only for people who take part in the run', async () => {
    const runId = await startRun();
    expect((await call('GET', documentUrl(runId), colleague)).statusCode).toBe(403);
    expect((await call('GET', documentUrl(runId), outsider)).statusCode).toBeGreaterThanOrEqual(403);
  });
});
