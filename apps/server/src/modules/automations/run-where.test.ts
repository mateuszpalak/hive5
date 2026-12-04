import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Agent, AgentsService, HiveNotification, Id, RunAgentOptions } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { FakeRunners } from '../../../test/fake-runners.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef, AutomationRunRecord } from './types.ts';

/**
 * PLQ-574 (D60, b2 with b1, a1): automatic starts of an automation's agent action run on the owner's
 * device ("Where to run"), only with a working sandbox and the network restriction, still without
 * owner authority (D5). Without one the run waits up to 24 h (`waiting`; missed schedule occurrences
 * fold into it), then it is `blocked` and the owner is told. Devices are fakes (FakeRunners).
 */

describe('where automatic automation starts run (PLQ-574, D60)', () => {
  let t: TestApp;
  let owner: { token: string; id: Id };
  let admin: { token: string; id: Id };
  let orgId: Id;
  const agentId = randomUUID();
  const calls: RunAgentOptions[] = [];
  const runners = new FakeRunners();
  const notifications: { users: Id[]; n: HiveNotification }[] = [];

  const internals = () => automationsInternals(t.services.automations)!;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
    const agent = (): Agent => ({
      id: agentId,
      orgId,
      slug: 'watcher',
      name: 'Watcher',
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
      async runAgent(_id: string, opts: RunAgentOptions) {
        calls.push(opts);
        return {
          runId: randomUUID(),
          agentId,
          events: (async function* () {})(),
          onEvent: () => () => {},
          done: Promise.resolve({ runId: randomUUID(), status: 'succeeded', result: 'Report: 1 new PR', error: null }),
          cancel: async () => {},
        };
      },
      getAgent: async (id: string) => (id === agentId ? agent() : null),
      getAgentBySlug: async () => agent(),
      listAgents: async () => [agent()],
      getRun: async () => null,
    } as unknown as AgentsService);
    t.services.provide('runners', runners.service());
    t.bus.on('notification', ({ notification }, meta) => {
      const audience = meta.audience;
      notifications.push({ users: audience && !Array.isArray(audience) && 'users' in audience ? (audience.users ?? []) : [], n: notification });
    });
    const a = await t.login('ola@example.com', 'Ola');
    owner = { token: a.token, id: a.user.id };
    const b = await t.login('adam@example.com', 'Adam');
    admin = { token: b.token, id: b.user.id };
    orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
    await t.app.inject({ method: 'PATCH', url: `/api/orgs/${orgId}/members/${admin.id}`, headers: t.bearer(owner.token), payload: { role: 'admin' } });
  });

  afterAll(() => t?.close());

  const created: Id[] = [];
  beforeEach(async () => {
    runners.clear();
    notifications.length = 0;
    // one automation per test: a webhook fires every matching automation of the org
    for (const id of created.splice(0)) await internals().service.remove(id, null);
  });

  async function create(trigger: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<AutomationDef> {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/automations',
      headers: t.bearer(owner.token),
      payload: { name: `A ${randomUUID().slice(0, 6)}`, trigger, actions: [{ kind: 'run_agent', agentId, instruction: 'Check', runner: 'server' }], ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    const automation = (res.json() as { automation: AutomationDef }).automation;
    created.push(automation.id);
    return automation;
  }

  async function run(id: Id): Promise<AutomationRunRecord> {
    await internals().engine.waitForRun(id);
    await t.bus.idle();
    return (await t.app.inject({ method: 'GET', url: `/api/automations/runs/${id}`, headers: t.bearer(owner.token) })).json().run as AutomationRunRecord;
  }

  const webhook = async (key?: string) =>
    (
      await t.services.automations.emitTrigger({
        orgId,
        kind: 'webhook',
        source: 'github',
        event: 'pull_request.opened',
        payload: { repo: 'acme/app', ...(key ? { dedupeKey: key } : {}) },
      })
    ).runIds;

  const callsOf = (runId: Id) => calls.filter((c) => c.context?.['automationRunId'] === runId);

  it("a webhook start runs the agent on the owner's sandboxed device (no longer the server), without owner authority", async () => {
    const device = runners.add(owner.id, orgId);
    const automation = await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' });
    const [runId] = await webhook();
    const done = await run(runId!);
    expect(done.status).toBe('succeeded');
    const call = callsOf(runId!).at(-1)!;
    // the action's own `runner: 'server'` is for runs by hand only
    expect(call.runnerTarget).toBe(`device:${device.id}`);
    expect(call.context?.provenance).toEqual({ kind: 'webhook', sourceId: `automation:${automation.id}`, onBehalfOfOwner: false });
  });

  it('b1: an unsandboxed device never takes it: blocked, nothing runs, the owner is told on the Notice Island', async () => {
    runners.add(owner.id, orgId, { sandboxKind: 'none' });
    const automation = await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' });
    const [runId] = await webhook();
    const done = await run(runId!);
    expect(done.status).toBe('blocked');
    expect(done.runnerHold).toEqual({ state: 'blocked', reason: 'needs_sandbox', deviceId: null });
    expect(done.steps).toEqual([]);
    expect(callsOf(runId!)).toHaveLength(0);
    const told = notifications.find((x) => x.users.includes(owner.id) && x.n.link === `/automations/${automation.id}`);
    expect(told?.n.kind).toBe('approval');
    expect(told?.n.title).toContain(automation.name);
  });

  it('offline: the run waits (nothing executed), then runs when the device comes online; a webhook retry is a duplicate meanwhile', async () => {
    const device = runners.add(owner.id, orgId, { online: false });
    await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' }, { dedupeKey: '{{payload.dedupeKey}}' });
    const key = `pr-${randomUUID()}`;
    const [runId] = await webhook(key);
    let r = await run(runId!);
    expect(r.status).toBe('waiting');
    expect(r.runnerHold).toMatchObject({ state: 'waiting', deviceId: device.id, anyDevice: true });
    expect(callsOf(runId!)).toHaveLength(0);
    // the same delivery again while it waits: recorded as a duplicate, not a second waiting run
    const [dup] = await webhook(key);
    expect(dup).not.toBe(runId);
    expect((await run(dup!)).status).toBe('no_changes');

    await runners.online(t.bus, device.id);
    await internals().engine.waitForRun(runId!);
    r = await run(runId!);
    expect(r.status).toBe('succeeded');
    expect(r.runnerHold).toBeNull();
    expect(callsOf(runId!).at(-1)!.runnerTarget).toBe(`device:${device.id}`);
  });

  it('missed schedule occurrences fold into the waiting run; it runs once', async () => {
    const device = runners.add(owner.id, orgId, { online: false });
    const automation = await create({ kind: 'schedule', preset: { type: 'interval', minutes: 5 } });
    const engine = internals().engine;
    const first = await engine.fireSchedule(automation.id, new Date('2026-12-01T10:00:00Z'));
    expect((await run(first!)).status).toBe('waiting');
    const second = await engine.fireSchedule(automation.id, new Date('2026-12-01T10:05:00Z'));
    const third = await engine.fireSchedule(automation.id, new Date('2026-12-01T10:10:00Z'));
    expect(second).toBe(first);
    expect(third).toBe(first);
    const r = await run(first!);
    expect(r.repeatCount).toBe(3);
    expect(r.runnerHold).toMatchObject({ state: 'waiting', coalesced: 2 });
    await runners.online(t.bus, device.id);
    await engine.waitForRun(first!);
    expect((await run(first!)).status).toBe('succeeded');
    expect(callsOf(first!)).toHaveLength(1);
  });

  it('after 24 h the wait ends blocked (timeout) and the owner is told; a device online later does not start it', async () => {
    const device = runners.add(owner.id, orgId, { online: false });
    const automation = await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' });
    const [runId] = await webhook();
    expect((await run(runId!)).status).toBe('waiting');
    expect(await internals().engine.expireWaiting(new Date(Date.now() + 60_000))).toBe(0);
    expect(await internals().engine.expireWaiting(new Date(Date.now() + 25 * 3600_000))).toBeGreaterThanOrEqual(1);
    const r = await run(runId!);
    expect(r.status).toBe('blocked');
    expect(r.runnerHold).toMatchObject({ state: 'blocked', reason: 'timeout' });
    expect(notifications.some((x) => x.users.includes(owner.id) && x.n.link === `/automations/${automation.id}`)).toBe(true);
    await runners.online(t.bus, device.id);
    expect((await run(runId!)).status).toBe('blocked');
    expect(callsOf(runId!)).toHaveLength(0);
  });

  it('"Where to run" names a device of the owner; a new owner does not move it (blocked until someone picks again)', async () => {
    const mine = runners.add(owner.id, orgId);
    const theirs = runners.add(admin.id, orgId);
    const bad = await t.app.inject({
      method: 'POST',
      url: '/api/automations',
      headers: t.bearer(owner.token),
      payload: { name: 'Pinned', trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'run_agent', agentId, instruction: 'x' }], runWhere: `device:${theirs.id}` },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.key).toBe('runWhereDeviceNotAuthor');
    const automation = await create({ kind: 'webhook', source: 'github', event: 'pull_request.opened' }, { runWhere: `device:${mine.id}` });
    expect(automation.runWhere).toBe(`device:${mine.id}`);
    let [runId] = await webhook();
    expect((await run(runId!)).status).toBe('succeeded');
    expect(callsOf(runId!).at(-1)!.runnerTarget).toBe(`device:${mine.id}`);

    // the admin hands the automation to themself: the device stays the old owner's (c1: unusable)
    const patched = await t.app.inject({ method: 'PATCH', url: `/api/automations/${automation.id}`, headers: t.bearer(admin.token), payload: { ownerId: admin.id } });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json().automation.runWhere).toBe(`device:${mine.id}`);
    [runId] = await webhook();
    const blocked = await run(runId!);
    expect(blocked.status).toBe('blocked');
    expect(blocked.runnerHold).toMatchObject({ state: 'blocked', reason: 'device_unavailable', deviceId: mine.id });
    expect(notifications.some((x) => x.users.includes(admin.id) && x.n.link === `/automations/${automation.id}`)).toBe(true);

    // the new owner picks their device (or "any of mine": null)
    const again = await t.app.inject({ method: 'PATCH', url: `/api/automations/${automation.id}`, headers: t.bearer(admin.token), payload: { runWhere: null } });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().automation.runWhere).toBeNull();
    [runId] = await webhook();
    expect((await run(runId!)).status).toBe('succeeded');
    expect(callsOf(runId!).at(-1)!.runnerTarget).toBe(`device:${theirs.id}`);
  });

  it("a run by hand of the owner ignores the action runner (D65): the owner's preferred device decides", async () => {
    runners.add(owner.id, orgId, { sandboxKind: 'none' });
    const automation = await create({ kind: 'event', event: 'task.created' });
    const res = await t.app.inject({ method: 'POST', url: `/api/automations/${automation.id}/run`, headers: t.bearer(owner.token), payload: {} });
    const { runId } = res.json() as { runId: Id };
    expect((await run(runId)).status).toBe('succeeded');
    expect(callsOf(runId).at(-1)!.runnerTarget).toBeUndefined();
  });
});
