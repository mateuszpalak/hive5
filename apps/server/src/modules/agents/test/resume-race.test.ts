import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRunContext, AuthTokenResponse, Id, RunnersService } from '@hive/contracts';
import { installFakeDevices, type FakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails } from '../types.ts';

type Hook = (() => Promise<void>) | null;

const gap = vi.hoisted(() => ({
  beforeRunIsSent: null as Hook,
  beforeDeviceTakesRun: null as Hook,
  beforeFailureIsStored: null as Hook,
  afterExpiredWaitsAreListed: null as Hook,
  expiredListings: [] as string[][],
}));

async function once(name: Exclude<keyof typeof gap, 'expiredListings'>): Promise<void> {
  const hook = gap[name];
  gap[name] = null;
  await hook?.();
}

vi.mock('../repo.ts', async (original) => {
  const actual = await original<typeof import('../repo.ts')>();
  return {
    ...actual,
    clearSessionDirectory: async (...args: Parameters<typeof actual.clearSessionDirectory>) => {
      await once('beforeRunIsSent');
      return actual.clearSessionDirectory(...args);
    },
    updateRun: async (...args: Parameters<typeof actual.updateRun>) => {
      if (args[2].status === 'failed') await once('beforeFailureIsStored');
      return actual.updateRun(...args);
    },
    expiredRunnerWaits: async (...args: Parameters<typeof actual.expiredRunnerWaits>) => {
      const ids = await actual.expiredRunnerWaits(...args);
      gap.expiredListings.push(ids);
      if (ids.length) await once('afterExpiredWaitsAreListed');
      return ids;
    },
  };
});

const OFFLINE = 'The device is offline';

let t: TestApp;
let devices: FakeDevices;
let agent: AgentDetails;
let owner: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let catalogDir: string;
let users = 0;
let freeSlots: number | null = null;

function refuseStartsWhenOffline(runners: RunnersService): void {
  const deviceRunner = runners.deviceRunner;
  runners.deviceRunner = (deviceId) => {
    const runner = deviceRunner(deviceId);
    if (!runner) return null;
    return {
      ...runner,
      start: async (job, sink) => {
        await once('beforeDeviceTakesRun');
        if (!runner.isAvailable()) throw new Error(OFFLINE);
        return runner.start(job, sink);
      },
    };
  };
}

const row = async (runId: Id) =>
  (await t.db<{ status: string; error: string | null; reason: string | null }[]>`SELECT status, error, runner_wait_reason AS reason FROM agent_runs WHERE id = ${runId}`)[0]!;
const reaches = (runId: Id, status: string) => waitUntil(async () => (await row(runId)).status === status, { timeoutMs: 4000, message: `run ${status}` });
const startsOf = (runId: Id) => devices.jobs.filter((job) => job.runId === runId).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
const cancel = (runId: Id) => t.app.inject({ method: 'POST', url: `/api/agents/runs/${runId}/cancel`, headers: t.bearer(owner.token) });
const expireWait = (runId: Id) => t.db`UPDATE agent_runs SET runner_wait_until = now() - interval '1 second' WHERE id = ${runId}`;

async function sweptAsExpired(runId: Id): Promise<void> {
  const before = gap.expiredListings.length;
  await waitUntil(() => gap.expiredListings.slice(before).some((ids) => ids.includes(runId)));
}

async function waitingRun(context: AgentRunContext = {}): Promise<{ device: Id; runId: Id }> {
  owner = await t.login(`resume${++users}@example.com`, `Resume ${users}`);
  const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(owner.token), payload: { name: `Resume ${users}`, permissions: 'full' } });
  agent = (res.json() as { agent: AgentDetails }).agent;
  orgId = agent.orgId;
  const device = devices.add(owner.user.id, orgId, { online: false }).id;
  const { runId } = await t.services.agents.runAgent(agent.id, { prompt: 'go', actingUserId: owner.user.id, runnerTarget: `device:${device}`, context });
  await reaches(runId, 'waiting_for_runner');
  await settle();
  return { device, runId };
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-resume-race-'));
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_LIMIT_PAUSE_SWEEP_MS: '100' } });
  devices = installFakeDevices(t, { autoDevice: false });
  const runners = t.services.get('runners');
  runners.freeSlots = () => freeSlots;
  refuseStartsWhenOffline(runners);
  fakeState().connected = true;
});

afterEach(() => {
  Object.assign(gap, { beforeRunIsSent: null, beforeDeviceTakesRun: null, beforeFailureIsStored: null, afterExpiredWaitsAreListed: null });
  freeSlots = null;
});

afterAll(async () => {
  await t?.close();
  await devices?.cleanup();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('a device that disconnects while a waiting run is being started (PLQ-927)', () => {
  it('fails the run like a first start does', async () => {
    const { device, runId } = await waitingRun();
    let statusAtDisconnect = '';
    gap.beforeDeviceTakesRun = async () => {
      statusAtDisconnect = (await row(runId)).status;
      await devices.setOnline(device, false);
    };
    await devices.setOnline(device, true);
    await reaches(runId, 'failed');
    expect(statusAtDisconnect).toBe('running');
    expect((await row(runId)).error).toBe(OFFLINE);
    expect(startsOf(runId)).toBe(0);
  });

  it('ends the run as cancelled when a person cancelled it in the same moment', async () => {
    const { device, runId } = await waitingRun();
    gap.beforeDeviceTakesRun = async () => {
      expect((await cancel(runId)).statusCode).toBe(200);
      await devices.setOnline(device, false);
    };
    await devices.setOnline(device, true);
    await reaches(runId, 'cancelled');
    expect(startsOf(runId)).toBe(0);
  });

  it('keeps the run waiting when the start fails before the run counts as running', async () => {
    const { device, runId } = await waitingRun();
    gap.beforeRunIsSent = async () => {
      throw new Error('database unavailable');
    };
    await devices.setOnline(device, true);
    await settle();
    expect((await row(runId)).status).toBe('waiting_for_runner');
    await devices.setOnline(device, true);
    await reaches(runId, 'succeeded');
    expect(startsOf(runId)).toBe(1);
  });
});

describe('a wait that expires while the run is being resumed (PLQ-927)', () => {
  it('lets a start that is under way win', async () => {
    const { device, runId } = await waitingRun();
    gap.beforeRunIsSent = async () => {
      await expireWait(runId);
      await sweptAsExpired(runId);
      await settle();
    };
    await devices.setOnline(device, true);
    await reaches(runId, 'succeeded');
    await settle();
    expect(await row(runId)).toMatchObject({ status: 'succeeded', error: null });
    expect(startsOf(runId)).toBe(1);
  });

  it('does not start a run whose wait is just being ended', async () => {
    const { device, runId } = await waitingRun();
    let online: Promise<void> | null = null;
    gap.beforeFailureIsStored = async () => {
      online = devices.setOnline(device, true);
      await settle();
    };
    await expireWait(runId);
    await reaches(runId, 'failed');
    await online;
    await settle();
    expect((await row(runId)).status).toBe('failed');
    expect(startsOf(runId)).toBe(0);
  });

  it('keeps a run that entered the slot queue with a new deadline after the sweep listed it', async () => {
    const { device, runId } = await waitingRun({ workflowRunId: crypto.randomUUID() });
    freeSlots = 0;
    gap.afterExpiredWaitsAreListed = async () => {
      await devices.setOnline(device, true);
      await waitUntil(async () => (await row(runId)).reason === 'busy');
    };
    await expireWait(runId);
    await waitUntil(async () => (await row(runId)).reason === 'busy');
    await settle();
    expect(await row(runId)).toMatchObject({ status: 'waiting_for_runner', error: null });
    freeSlots = 1;
    await reaches(runId, 'succeeded');
    expect(startsOf(runId)).toBe(1);
  });
});
