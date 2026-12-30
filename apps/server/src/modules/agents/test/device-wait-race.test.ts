import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRunContext, AuthTokenResponse, Id } from '@hive/contracts';
import { installFakeDevices, type FakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails } from '../types.ts';

type Hook = (() => Promise<void>) | null;

const gap = vi.hoisted(() => ({
  beforeWaitIsStored: null as Hook,
  beforeQueueIsStored: null as Hook,
  beforeRunIsSent: null as Hook,
  listings: 0,
}));

async function once(name: 'beforeWaitIsStored' | 'beforeQueueIsStored' | 'beforeRunIsSent'): Promise<void> {
  const hook = gap[name];
  gap[name] = null;
  await hook?.();
}

vi.mock('../repo.ts', async (original) => {
  const actual = await original<typeof import('../repo.ts')>();
  return {
    ...actual,
    setRunnerWaitUntil: async (...args: Parameters<typeof actual.setRunnerWaitUntil>) => {
      await once('beforeWaitIsStored');
      return actual.setRunnerWaitUntil(...args);
    },
    clearSessionDirectory: async (...args: Parameters<typeof actual.clearSessionDirectory>) => {
      await once('beforeRunIsSent');
      return actual.clearSessionDirectory(...args);
    },
    waitingRunsFor: async (...args: Parameters<typeof actual.waitingRunsFor>) => {
      const ids = await actual.waitingRunsFor(...args);
      gap.listings++;
      return ids;
    },
  };
});

vi.mock('../run/queue.ts', async (original) => {
  const actual = await original<typeof import('../run/queue.ts')>();
  return {
    ...actual,
    enterSlotQueue: async (...args: Parameters<typeof actual.enterSlotQueue>) => {
      await once('beforeQueueIsStored');
      return actual.enterSlotQueue(...args);
    },
  };
});

let t: TestApp;
let devices: FakeDevices;
let agent: AgentDetails;
let owner: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let catalogDir: string;
let users = 0;
let freeSlots: number | null = null;

async function person(): Promise<void> {
  owner = await t.login(`race${++users}@example.com`, `Race ${users}`);
  const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(owner.token), payload: { name: `Race ${users}`, permissions: 'full' } });
  agent = (res.json() as { agent: AgentDetails }).agent;
  orgId = agent.orgId;
}

const offlineDevice = () => devices.add(owner.user.id, orgId, { online: false }).id;
const start = async (runnerTarget: string, context: AgentRunContext = {}) => (await t.services.agents.runAgent(agent.id, { prompt: 'go', actingUserId: owner.user.id, runnerTarget, context })).runId;
const startsOf = (runId: Id) => devices.jobs.filter((job) => job.runId === runId).length;
const row = async (runId: Id) => (await t.db<{ status: string; error: string | null; runner: string }[]>`SELECT status, error, runner FROM agent_runs WHERE id = ${runId}`)[0]!;
const reaches = (runId: Id, status: string) => waitUntil(async () => (await row(runId)).status === status, { timeoutMs: 4000, message: `run ${status}` });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function comesOnlineUnnoticed(deviceId: Id): Promise<void> {
  const before = gap.listings;
  await devices.setOnline(deviceId, true);
  await waitUntil(() => gap.listings > before);
}

const cancel = (runId: Id) => t.app.inject({ method: 'POST', url: `/api/agents/runs/${runId}/cancel`, headers: t.bearer(owner.token) });

const limitAt = (usedPercent: number) =>
  t.services.get('providers').recordLimits(owner.user.id, 'claude', {
    provider: 'claude',
    windows: [{ id: 'five_hour', label: '5 hours', usedPercent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
    fetchedAt: new Date().toISOString(),
    stale: false,
  });

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-wait-race-'));
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  devices = installFakeDevices(t, { autoDevice: false });
  t.services.get('runners').freeSlots = () => freeSlots;
  fakeState().connected = true;
});

afterEach(() => {
  Object.assign(gap, { beforeWaitIsStored: null, beforeQueueIsStored: null, beforeRunIsSent: null });
  freeSlots = null;
});

afterAll(async () => {
  await t?.close();
  await devices?.cleanup();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('a device that connects while a run starts to wait (PLQ-925)', () => {
  it('starts the run once on its chosen device', async () => {
    await person();
    const device = offlineDevice();
    gap.beforeWaitIsStored = () => comesOnlineUnnoticed(device);
    const runId = await start(`device:${device}`);
    await reaches(runId, 'succeeded');
    await settle();
    expect(startsOf(runId)).toBe(1);
  });

  it('starts a run for any device on another device of the person', async () => {
    await person();
    const [first, second] = [offlineDevice(), offlineDevice()];
    let awaited = '';
    gap.beforeWaitIsStored = async () => {
      awaited = (await t.db<{ runner: string }[]>`SELECT runner FROM agent_runs WHERE agent_id = ${agent.id}`)[0]!.runner;
      await comesOnlineUnnoticed(awaited === `device:${first}` ? second : first);
    };
    const runId = await start('my-device');
    await reaches(runId, 'succeeded');
    await settle();
    expect(awaited).toMatch(/^device:/);
    expect((await row(runId)).runner).not.toBe(awaited);
    expect(startsOf(runId)).toBe(1);
  });

  it('starts a run for any device once when two devices connect together', async () => {
    await person();
    const [first, second] = [offlineDevice(), offlineDevice()];
    const runId = await start('my-device');
    await reaches(runId, 'waiting_for_runner');
    await settle();
    await Promise.all([devices.setOnline(first, true), devices.setOnline(second, true)]);
    await reaches(runId, 'succeeded');
    await settle();
    expect(startsOf(runId)).toBe(1);
  });

  it('keeps waiting while the device stays offline', async () => {
    await person();
    const runId = await start(`device:${offlineDevice()}`);
    await reaches(runId, 'waiting_for_runner');
    await settle();
    expect((await row(runId)).status).toBe('waiting_for_runner');
    expect(startsOf(runId)).toBe(0);
  });

  it('lets a cancel before the waiting state is stored win', async () => {
    await person();
    const device = offlineDevice();
    let runId = '';
    const known = new Promise<string>((resolve) => {
      gap.beforeWaitIsStored = async () => {
        await comesOnlineUnnoticed(device);
        expect((await cancel(await known)).statusCode).toBe(200);
      };
      void start(`device:${device}`).then((id) => resolve((runId = id)));
    });
    await known;
    await reaches(runId, 'cancelled');
    await settle();
    expect((await row(runId)).status).toBe('cancelled');
    expect(startsOf(runId)).toBe(0);
  });

  it('lets a cancel win while the waiting run is being sent to the device', async () => {
    await person();
    const device = offlineDevice();
    const runId = await start(`device:${device}`);
    await reaches(runId, 'waiting_for_runner');
    await settle();
    gap.beforeRunIsSent = async () => {
      expect((await cancel(runId)).statusCode).toBe(200);
    };
    await devices.setOnline(device, true);
    await reaches(runId, 'cancelled');
    await settle();
    expect((await row(runId)).status).toBe('cancelled');
    expect(startsOf(runId)).toBe(0);
  });

  it('checks the payer limit again before it starts the run (D9)', async () => {
    await person();
    const device = offlineDevice();
    gap.beforeWaitIsStored = async () => {
      await limitAt(100);
      await comesOnlineUnnoticed(device);
    };
    const runId = await start(`device:${device}`);
    await reaches(runId, 'failed');
    expect((await row(runId)).error).toMatch(/used up/);
    expect(startsOf(runId)).toBe(0);
  });
});

describe('a slot that frees while a run enters the queue (PLQ-925)', () => {
  it('starts the queued run once without waiting for the sweeper', async () => {
    await person();
    const device = devices.add(owner.user.id, orgId).id;
    freeSlots = 0;
    gap.beforeQueueIsStored = async () => {
      freeSlots = 1;
    };
    const runId = await start(`device:${device}`, { workflowRunId: crypto.randomUUID() });
    await reaches(runId, 'succeeded');
    await settle();
    expect(startsOf(runId)).toBe(1);
  });
});
