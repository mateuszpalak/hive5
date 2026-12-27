import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent, AgentsService, RunAgentOptions, StartWorkflowRunInput, WorkflowRun, WorkflowsService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { automationsInternals } from './index.ts';
import { actionProvenance, automationRunProvenance } from './provenance.ts';
import type { AutomationDef, AutomationRunRecord } from './types.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();

describe('automation run provenance', () => {
  const automation = { id: randomUUID(), ownerId: OWNER };
  it('maps triggers to provenance and owner authority', () => {
    expect(automationRunProvenance(automation, { triggerKind: 'schedule', triggerEvent: null })).toEqual({ kind: 'schedule', sourceId: automation.id, onBehalfOfOwner: true });
    expect(automationRunProvenance(automation, { triggerKind: 'webhook', triggerEvent: 'pull_request.opened', source: 'github' })).toEqual({
      kind: 'webhook',
      sourceId: 'github:pull_request.opened',
      onBehalfOfOwner: false,
    });
    expect(automationRunProvenance(automation, { triggerKind: 'poll', triggerEvent: 'pull_request.opened', source: 'github' }).kind).toBe('webhook');
    expect(automationRunProvenance(automation, { triggerKind: 'event', triggerEvent: 'task.created' })).toEqual({ kind: 'event', sourceId: 'task.created', onBehalfOfOwner: false });
    expect(automationRunProvenance(automation, { triggerKind: 'manual', triggerEvent: null, actingUserId: OWNER }).onBehalfOfOwner).toBe(true);
    expect(automationRunProvenance(automation, { triggerKind: 'manual', triggerEvent: null, actingUserId: ADMIN })).toEqual({
      kind: 'user',
      actorId: ADMIN,
      sourceId: automation.id,
      onBehalfOfOwner: false,
    });
    expect(actionProvenance(automation.id, { provenance: { kind: 'webhook', sourceId: 'x', onBehalfOfOwner: false } })).toEqual({
      kind: 'webhook',
      sourceId: `automation:${automation.id}`,
      onBehalfOfOwner: false,
    });
    expect(actionProvenance(automation.id, { provenance: null }).onBehalfOfOwner).toBe(true);
  });
});

describe('provenance of automation runs (integration)', () => {
  let t: TestApp;
  let owner: { token: string; id: string };
  let admin: { token: string; id: string };
  let orgId: string;
  const agentId = randomUUID();
  const agentCalls: RunAgentOptions[] = [];
  const workflowStarts: StartWorkflowRunInput[] = [];
  const runners = new FakeRunners();
  let ownerDevice: string;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
    const agent = (): Agent => ({
      id: agentId,
      orgId,
      slug: 'digest',
      name: 'Digest',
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    t.services.provide('agents', {
      async runAgent(id: string, opts: RunAgentOptions) {
        agentCalls.push(opts);
        return {
          runId: randomUUID(),
          agentId: id,
          events: (async function* () {})(),
          onEvent: () => () => {},
          done: Promise.resolve({ runId: randomUUID(), status: 'succeeded', result: 'ok', error: null }),
          cancel: async () => {},
        };
      },
      getAgent: async (id: string) => (id === agentId ? agent() : null),
      getAgentBySlug: async () => agent(),
      listAgents: async () => [agent()],
      getRun: async () => null,
    } as unknown as AgentsService);
    t.services.provide('workflows', {
      getDefinition: async (id: string) => ({ id, orgId, createdBy: owner.id }),
      async startRun(input: StartWorkflowRunInput) {
        workflowStarts.push(input);
        return {
          id: randomUUID(),
          workflowId: input.workflowId,
          workflowVersion: 1,
          orgId: input.orgId,
          projectId: null,
          taskId: null,
          status: 'running',
          context: {},
          startedBy: input.startedBy,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          steps: [],
        } satisfies WorkflowRun;
      },
    } as unknown as WorkflowsService);
    const a = await t.login('ola@example.com', 'Ola');
    owner = { token: a.token, id: a.user.id };
    const b = await t.login('adam@example.com', 'Adam');
    admin = { token: b.token, id: b.user.id };
    const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(owner.token) })).json() as { orgs: { id: string }[] };
    orgId = orgs.orgs[0]!.id;
    await t.app.inject({ method: 'PATCH', url: `/api/orgs/${orgId}/members/${admin.id}`, headers: t.bearer(owner.token), payload: { role: 'admin' } });
    ownerDevice = runners.add(owner.id, orgId).id;
    t.services.provide('runners', runners.service());
  });

  afterAll(() => t.close());

  async function create(trigger: Record<string, unknown>): Promise<AutomationDef> {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/automations',
      headers: t.bearer(owner.token),
      payload: {
        name: `Test ${randomUUID().slice(0, 6)}`,
        trigger,
        actions: [
          { kind: 'run_agent', agentId, instruction: 'Check', runner: 'my-device' },
          { kind: 'run_workflow', workflowId: randomUUID() },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { automation: AutomationDef }).automation;
  }

  async function lastRun(id: string): Promise<AutomationRunRecord> {
    const internals = automationsInternals(t.services.automations)!;
    await new Promise((r) => setTimeout(r, 10));
    const runs = (await t.app.inject({ method: 'GET', url: `/api/automations/${id}/runs`, headers: t.bearer(owner.token) })).json() as { runs: AutomationRunRecord[] };
    await internals.engine.waitForRun(runs.runs[0]!.id);
    const again = (await t.app.inject({ method: 'GET', url: `/api/automations/runs/${runs.runs[0]!.id}`, headers: t.bearer(owner.token) })).json() as { run: AutomationRunRecord };
    return again.run;
  }

  it("a webhook run records its provenance and runs the agent (on the owner's device, D60) and workflow without owner authority", async () => {
    const automation = await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' });
    const { runIds } = await t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'github', event: 'pull_request.opened', payload: { repo: 'acme/app' } });
    expect(runIds).toHaveLength(1);
    await automationsInternals(t.services.automations)!.engine.waitForRun(runIds[0]!);
    const run = await lastRun(automation.id);
    expect(run.provenance).toEqual({ kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false });
    const call = agentCalls.at(-1)!;
    expect(call.runnerTarget).toBe(`device:${ownerDevice}`);
    expect(call.context?.provenance).toEqual({ kind: 'webhook', sourceId: `automation:${automation.id}`, onBehalfOfOwner: false });
    expect(workflowStarts.at(-1)!.provenance).toEqual({ kind: 'webhook', sourceId: `automation:${automation.id}`, onBehalfOfOwner: false });
  });

  it('a manual run by the owner keeps the owner authority; by an admin it does not', async () => {
    const automation = await create({ kind: 'event', event: 'task.created' });
    const mine = await t.app.inject({ method: 'POST', url: `/api/automations/${automation.id}/run`, headers: t.bearer(owner.token), payload: {} });
    expect(mine.statusCode, mine.body).toBeLessThan(300);
    let run = await lastRun(automation.id);
    expect(run.provenance).toMatchObject({ kind: 'user', actorId: owner.id, onBehalfOfOwner: true });
    expect(agentCalls.at(-1)!.runnerTarget).toBeUndefined();
    const theirs = await t.app.inject({ method: 'POST', url: `/api/automations/${automation.id}/run`, headers: t.bearer(admin.token), payload: {} });
    expect(theirs.statusCode, theirs.body).toBeLessThan(300);
    run = await lastRun(automation.id);
    expect(run.provenance).toMatchObject({ kind: 'user', actorId: admin.id, onBehalfOfOwner: false });
    expect(agentCalls.at(-1)!.runnerTarget).toBe(`device:${ownerDevice}`);
  });
});
