import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentsService, HiveNotification, Id, Installation, RunAgentOptions, StartWorkflowRunInput, WorkflowsService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { CatalogBridge } from './catalog-bridge.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef, OwnedRunRecord } from './types.ts';

type Person = { token: string; id: Id };

let t: TestApp;
let admin: Person;
let owner: Person;
let orgId: Id;
const agentId = randomUUID();
const ownersWorkflow = randomUUID();
const adminsWorkflow = randomUUID();
const agentCalls: RunAgentOptions[] = [];
const workflowStarts: StartWorkflowRunInput[] = [];
const notified: { users: Id[]; n: HiveNotification }[] = [];
const runners = new FakeRunners();
const trigger = { kind: 'webhook', source: 'github', event: 'pull_request.opened' };
const askAgent = (instruction: string) => [{ kind: 'run_agent', agentId, instruction }];

async function api<T>(method: 'GET' | 'POST' | 'PATCH', url: string, by: Person, payload?: object): Promise<{ status: number; body: T; key?: string }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(by.token), ...(payload ? { payload } : {}) });
  const body = res.json() as T & { error?: { key?: string } };
  return { status: res.statusCode, body, ...(body.error?.key ? { key: body.error.key } : {}) };
}

async function create(by: Person, over: object = {}): Promise<AutomationDef> {
  const res = await api<{ automation: AutomationDef }>('POST', '/api/automations', by, { name: 'Digest', trigger, actions: askAgent('Check'), ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.automation;
}

const patch = (id: Id, by: Person, body: object) => api<{ automation: AutomationDef }>('PATCH', `/api/automations/${id}`, by, body);
const engine = () => automationsInternals(t.services.automations)!.engine;

async function deliver(): Promise<Id[]> {
  const { runIds } = await t.services.automations.emitTrigger({ orgId, kind: 'webhook', source: 'github', event: 'pull_request.opened', payload: { repo: 'acme/app' } });
  for (const id of runIds) await engine().waitForRun(id);
  return runIds;
}

async function turnAllOff(): Promise<void> {
  await t.db`UPDATE automations SET enabled = false`;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  t.services.provide('agents', {
    async runAgent(id: string, options: RunAgentOptions) {
      agentCalls.push(options);
      const runId = randomUUID();
      return { runId, agentId: id, done: Promise.resolve({ runId, status: 'succeeded', result: 'private answer', error: null }), cancel: async () => {} };
    },
    getAgent: async (id: string) => ({ id, orgId, name: 'Digest' }),
  } as unknown as AgentsService);
  const authors = new Map<Id, () => Id>([
    [ownersWorkflow, () => owner.id],
    [adminsWorkflow, () => admin.id],
  ]);
  t.services.provide('workflows', {
    getDefinition: async (id: string) => (authors.has(id) ? { id, orgId, createdBy: authors.get(id)!() } : null),
    async startRun(input: StartWorkflowRunInput) {
      workflowStarts.push(input);
      return { id: randomUUID(), status: 'running' };
    },
  } as unknown as WorkflowsService);
  t.services.provide('runners', runners.service());
  t.bus.on('notification', ({ notification }, { audience }) => {
    if (audience && !Array.isArray(audience) && 'users' in audience) notified.push({ users: audience.users ?? [], n: notification });
  });
  const a = await t.login('admin@example.com', 'Ada');
  admin = { token: a.token, id: a.user.id };
  const b = await t.login('owner@example.com', 'Olek');
  owner = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  runners.add(owner.id, orgId);
  runners.add(admin.id, orgId);
});

afterAll(() => t.close());

it('PLQ-883: an automation an admin sets up for a member stays off until the member turns it on', async () => {
  const automation = await create(admin, { ownerId: owner.id, enabled: true });
  expect(automation.enabled).toBe(false);
  expect(notified.at(-1)).toMatchObject({ users: [owner.id], n: { link: `/automations/${automation.id}` } });
  expect(await deliver()).toEqual([]);
  expect(await patch(automation.id, admin, { enabled: true })).toMatchObject({ status: 403, key: 'onlyOwnerTurnsOnAutomation' });
  expect(await api('POST', `/api/automations/${automation.id}/run`, admin, {})).toMatchObject({ status: 403, key: 'onlyOwnerRunsOffAutomation' });
  expect(agentCalls).toHaveLength(0);

  expect((await patch(automation.id, owner, { enabled: true })).body.automation.enabled).toBe(true);
  expect(await deliver()).toHaveLength(1);
  expect(agentCalls.at(-1)!.actingUserId).toBe(owner.id);
  await turnAllOff();
});

it("PLQ-883: an admin's change of what runs turns a member's automation off; a rename does not", async () => {
  const automation = await create(owner);
  expect((await patch(automation.id, admin, { name: 'Renamed', actions: automation.actions, trigger: automation.trigger, enabled: true })).body.automation).toMatchObject({
    name: 'Renamed',
    enabled: true,
  });
  for (const change of [{ actions: askAgent('Something else') }, { trigger: { ...trigger, event: 'push' } }]) {
    expect((await patch(automation.id, admin, { ...change, enabled: true })).body.automation.enabled).toBe(false);
    expect(notified.at(-1)!.users).toEqual([owner.id]);
    expect((await patch(automation.id, owner, { enabled: true })).body.automation.enabled).toBe(true);
  }
  expect((await patch(automation.id, admin, { ownerId: admin.id, enabled: true })).body.automation.enabled).toBe(true);
  expect((await patch(automation.id, admin, { ownerId: owner.id, enabled: true })).body.automation.enabled).toBe(false);
  await turnAllOff();
});

it('PLQ-883: a run that waits for a device does not start with a definition its owner has not accepted', async () => {
  const automation = await create(owner);
  const device = [...runners.devices.values()].find((d) => d.ownerId === owner.id)!;
  device.online = false;
  const [runId] = await deliver();
  const calls = agentCalls.length;
  await patch(automation.id, admin, { actions: askAgent('Injected') });
  device.online = true;
  expect(await engine().resumeWaiting({ ...device, orgId })).toBe(0);
  expect(agentCalls).toHaveLength(calls);
  await patch(automation.id, owner, { enabled: true });
  expect(await engine().resumeWaiting({ ...device, orgId })).toBe(1);
  await engine().waitForRun(runId!);
  await turnAllOff();
});

it('PLQ-883: only the person a run ran for reads its payload and output, also after a change of the owner', async () => {
  const automation = await create(owner);
  const [runId] = await deliver();
  const read = async (by: Person) => (await api<{ run: OwnedRunRecord }>('GET', `/api/automations/runs/${runId}`, by)).body.run;
  const listed = async (by: Person) => (await api<{ runs: OwnedRunRecord[] }>('GET', `/api/automations/${automation.id}/runs`, by)).body.runs[0]!;
  const hidden = { status: 'succeeded', triggerPayload: {}, output: null, steps: [{ status: 'succeeded', output: null }] };
  expect(JSON.stringify(await read(owner))).toContain('private answer');
  expect(await read(admin)).toMatchObject(hidden);
  expect(await listed(admin)).toMatchObject(hidden);
  await patch(automation.id, admin, { ownerId: admin.id });
  expect(await read(admin)).toMatchObject(hidden);
  expect(await listed(admin)).toMatchObject(hidden);
  expect(JSON.stringify(await read(owner))).toContain('private answer');
  await turnAllOff();
});

it('PLQ-883: an automatic start uses only a workflow of the automation owner', async () => {
  const start = (workflowId: Id) => [{ kind: 'run_workflow', workflowId }];
  const refused = await api('POST', '/api/automations', owner, { name: 'Flow', trigger, actions: start(adminsWorkflow) });
  expect(refused).toMatchObject({ status: 400, key: 'automationWorkflowOfAnotherAuthor' });
  expect(await api('POST', '/api/automations', owner, { name: 'Flow', trigger, actions: start(randomUUID()) })).toMatchObject({ status: 400, key: 'workflowNotFound' });

  const automation = await create(owner, { actions: start(ownersWorkflow) });
  await deliver();
  expect(workflowStarts).toHaveLength(1);
  await t.db`UPDATE automations SET actions = ${t.db.json(start(adminsWorkflow))} WHERE id = ${automation.id}`;
  const [runId] = await deliver();
  const { run } = (await api<{ run: OwnedRunRecord }>('GET', `/api/automations/runs/${runId}`, owner)).body;
  expect(run).toMatchObject({ status: 'failed', steps: [{ error: expect.stringMatching(/only a workflow of the person/) }] });
  expect(workflowStarts).toHaveLength(1);

  expect((await patch(automation.id, owner, { enabled: false })).status).toBe(200);
  expect((await api('POST', `/api/automations/${automation.id}/run`, owner, {})).status).toBe(202);
  await expect.poll(() => workflowStarts.length).toBe(2);
  expect(workflowStarts[1]!.startedBy).toEqual({ kind: 'user', id: owner.id });
});

it("PLQ-883: marketplace settings another person changes turn the owner's automation off", async () => {
  const written: { by: Id; enabled: boolean | undefined }[] = [];
  const existing = { id: randomUUID(), orgId, catalogSlug: 'digest', ownerId: owner.id, enabled: false, configMissing: ['Project'], projectId: null, trigger, actions: [] };
  const service = { update: async (_id: Id, writes: { enabled?: boolean }, by: Id) => void written.push({ by, enabled: writes.enabled }) };
  const repo = { list: async () => [existing], catalogBase: async () => null, setCatalogState: async () => {} };
  const item = await mkdtemp(join(tmpdir(), 'hive-automation-'));
  try {
    await writeFile(`${item}/automation.json`, JSON.stringify({ trigger, actions: askAgent('Check') }));
    const installation = { orgId, kind: 'automation', slug: 'digest', enabled: true, settings: {}, installedBy: owner.id } as unknown as Installation;
    const marketplace = { getInstalledItem: async () => ({ dir: item, manifest: { name: 'Digest' }, installation }) };
    const ctx = { identity: t.identity, services: { optional: () => marketplace }, bus: { emit: async () => {} }, log: { warn: (...args: unknown[]) => expect.fail(JSON.stringify(args)) } };
    const bridge = new CatalogBridge(ctx as never, repo as never, service as never);
    await bridge.onEvent('marketplace.settings.updated', { installation, updatedBy: admin.id });
    await bridge.onEvent('marketplace.settings.updated', { installation, updatedBy: owner.id });
    expect(written).toEqual([
      { by: admin.id, enabled: undefined },
      { by: owner.id, enabled: true },
    ]);
  } finally {
    await rm(item, { recursive: true, force: true });
  }
});

it('migration 625 turns off only automations somebody else defined and the owner has not saved since', async () => {
  const mine = await create(owner);
  const imposed = await create(owner);
  const accepted = await create(owner);
  await patch(imposed.id, admin, { actions: askAgent('Changed') });
  await patch(accepted.id, admin, { actions: askAgent('Changed') });
  await patch(accepted.id, owner, { enabled: true });
  await t.db`UPDATE automations SET enabled = true WHERE id = ${imposed.id}`;
  const sql = await readFile(new URL('./migrations/625_automations_owner_consent.sql', import.meta.url), 'utf8');
  for (let i = 0; i < 2; i++) {
    await t.db.unsafe(sql);
    const rows = await t.db<{ id: Id }[]>`SELECT id FROM automations WHERE enabled AND id = ANY(${[mine.id, imposed.id, accepted.id]}::uuid[])`;
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set([mine.id, accepted.id]));
  }
});
