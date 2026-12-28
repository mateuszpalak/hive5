import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthTokenResponse, Id, Runner } from '@hive/contracts';
import { createLogger, type Logger } from '../../../core/logger.ts';
import { FakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';

const CANCEL_FALLBACK_MS = 15_000;
const FALLBACK_FAILED = 'finalizing a cancelled run failed';

const deviceIgnoringCancel: Runner = {
  id: 'device:deaf',
  kind: 'device',
  isAvailable: () => true,
  start: async () => ({ steer: async () => {}, interrupt: async () => {} }),
};

function holdFallbackTimers() {
  const held = new Map<unknown, () => void>();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const timer = realSetTimeout(fn, ms, ...args);
    if (ms === CANCEL_FALLBACK_MS) held.set(timer, fn);
    return timer;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
    held.delete(timer);
    realClearTimeout(timer);
  });
  return {
    pending: () => held.size,
    elapse: () => {
      for (const [timer, fn] of [...held]) {
        held.delete(timer);
        realClearTimeout(timer as NodeJS.Timeout);
        fn();
      }
    },
  };
}

let t: TestApp;
let user: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;
let timers: ReturnType<typeof holdFallbackTimers>;
let logged: ReturnType<typeof vi.fn>;
const unhandled: unknown[] = [];
const onUnhandled = (err: unknown) => void unhandled.push(err);

async function api<T>(method: 'GET' | 'POST', url: string, payload?: object): Promise<T> {
  const res = await t.app.inject({ method, url, headers: t.bearer(user.token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

const runOf = async (runId: Id) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`)).run;

async function cancelIgnoredRun(): Promise<Id> {
  const { agent } = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Worker', permissions: 'full' });
  const { run } = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'wait' });
  await waitUntil(async () => (await runOf(run.id)).status === 'running');
  await api('POST', `/api/agents/runs/${run.id}/cancel`, {});
  expect((await runOf(run.id)).status).toBe('running');
  expect(timers.pending()).toBe(1);
  return run.id;
}

function observedLogger(): Logger {
  const log = createLogger({ level: 'silent' });
  const child = log.child.bind(log);
  log.child = ((...args: Parameters<typeof child>) => {
    const module = child(...args);
    module.error = logged as unknown as Logger['error'];
    return module;
  }) as typeof log.child;
  return log;
}

const settleRejections = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(async () => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  logged = vi.fn();
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-cancel-fallback-'));
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir }, log: observedLogger() });
  t.services.provide('runners', { ...new FakeDevices(t).service(), deviceRunner: () => deviceIgnoringCancel });
  user = await t.login('ola@cancel-fallback.test', 'Ola');
  fakeState().connected = true;
  timers = holdFallbackTimers();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
  process.off('unhandledRejection', onUnhandled);
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('a cancelled run whose device does not stop (PLQ-929)', () => {
  it('ends as cancelled after the fallback time', async () => {
    const runId = await cancelIgnoredRun();
    timers.elapse();
    await waitUntil(async () => (await runOf(runId)).status === 'cancelled');
    expect((await runOf(runId)).error).toMatch(/Cancelled by/);
  });

  it('leaves no fallback behind when the server closes', async () => {
    await cancelIgnoredRun();
    await t.close();
    const pendingAfterClose = timers.pending();
    timers.elapse();
    await settleRejections();
    expect(unhandled).toEqual([]);
    expect(pendingAfterClose).toBe(0);
  });

  it('logs a fallback that fails instead of leaving the rejection unhandled', async () => {
    const runId = await cancelIgnoredRun();
    await t.db.end();
    timers.elapse();
    await settleRejections();
    expect(unhandled).toEqual([]);
    expect(logged).toHaveBeenCalledWith({ err: expect.objectContaining({ code: 'CONNECTION_ENDED' }) as unknown, runId }, FALLBACK_FAILED);
  });
});
