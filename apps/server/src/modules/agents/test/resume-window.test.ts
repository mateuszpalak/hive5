import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  RESUME_WINDOW_MS,
  resumeWindowEndsAt,
  runEndOf,
  type AgentDetails,
  type AgentRunDetails,
  type AuthTokenResponse,
  type ContinueRunPreview,
  type ContinueRunResponse,
  type HiveNotification,
  type RegisterDeviceResponse,
  type ReleaseRunResponse,
  type RunnerServerMessage,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-617 (D67 b1 c1 e1): "Wait for me" and the resume window. A fake device speaks /ws/runner v2;
 * with feature `resume_window` the job carries the payer's window and the run records it, the
 * continue preview says until when the same session stays, "End" sends `run.release`, and a
 * same-session continuation is told which run's worktree to take over. The device side (the kept
 * worktree, its ref, the release) is covered by `crates/hive5-core/tests/runner.rs`.
 */

let t: TestApp;
let base: string;
let pluginsDir: string;
let owner: AuthTokenResponse;
let reader: AuthTokenResponse;
const notices: HiveNotification[] = [];

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

class Device {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.5.0', os: 'linux', protocol: 2, features });
    await this.next('hello');
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next<T extends RunnerServerMessage['t']>(type: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<RunnerServerMessage, { t: T }>> {
    return waitFor(() => this.messages.find((m) => m.t === type && pred(m as Extract<RunnerServerMessage, { t: T }>)) as Extract<RunnerServerMessage, { t: T }> | undefined);
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

const FEATURES = ['seq', 'resume', 'approvals', 'steer', 'repo_paths'];

async function deviceAgent(): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Laptop ${crypto.randomUUID().slice(0, 4)}`, os: 'linux' })).body;
  const agent = (
    await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Coder ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions: 'full' })
  ).body.agent;
  return { device, agent };
}

/** a device run started from the agent page; the device answers it and ends the turn */
async function deviceRun(dev: Device, agentId: string, body: Record<string, unknown>, opts: { continueOf?: string; text?: string } = {}) {
  const runId = opts.continueOf
    ? (await api<ContinueRunResponse>('POST', `/api/agents/runs/${opts.continueOf}/continue`, owner.token, { text: opts.text ?? 'more' })).body.run.id
    : (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, owner.token, { prompt: 'Fix the payment', ...body })).body.run.id;
  const start = await dev.next('run.start', (m) => m.job.runId === runId);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
  await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run.status === 'succeeded');
  await t.bus.idle();
  return { runId, job: start.job };
}

const preview = async (runId: string, token = owner.token) => (await api<ContinueRunPreview>('GET', `/api/agents/runs/${runId}/continue`, token)).body;
const windowRow = async (runId: string) =>
  (
    await t.db<{ windowMs: number | null; releasedAt: string | null; context: Record<string, unknown> }[]>`
    SELECT resume_window_ms AS window_ms, resume_released_at AS released_at, context FROM agent_runs WHERE id = ${runId}`
  )[0]!;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@resume.test', 'Ola');
  reader = await t.login('piotr@resume.test', 'Piotr');
  fakeState().connected = true;
  t.bus.on('notification', ({ notification }) => void notices.push(notification));
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('the resume window on a device with `resume_window` (PLQ-617)', () => {
  it('"Wait for me": the window from the payer\'s settings, the preview until when, a notice, "End" sends run.release', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, [...FEATURES, 'resume_window']);
    expect((await api('PATCH', '/api/me/settings', owner.token, { runEnd: { mode: 'wait', window: '1h' } })).status).toBe(200);

    const { runId, job } = await deviceRun(dev, agent.id, { waitForMe: true });
    expect(job.resumeWindowMs).toBe(RESUME_WINDOW_MS['1h']);
    expect(job.continuesRunId).toBeUndefined();
    const row = await windowRow(runId);
    expect(row.windowMs).toBe(3_600_000);
    expect(row.context['waitForMe']).toBe(true);

    const p = await preview(runId);
    expect(p).toMatchObject({ mode: 'same_session', waiting: true, canEnd: true, payer: true });
    const left = new Date(p.windowEndsAt!).getTime() - Date.now();
    expect(left).toBeGreaterThan(55 * 60_000);
    expect(left).toBeLessThanOrEqual(60 * 60_000);
    // the Notice Island's "waiting for you" (D67 e1), not the plain "finished"
    const notice = await waitFor(() => notices.find((n) => n.link === `/agents/runs/${runId}#waiting`));
    expect(notice).toMatchObject({ kind: 'agent', title: `${agent.name} finished and is waiting for you` });

    // someone else cannot end it; an API token cannot either
    expect((await api('POST', `/api/agents/runs/${runId}/release`, reader.token, {})).status).toBe(404);
    const token = await t.auth.createApiToken(owner.user.id, 'script');
    expect((await api('POST', `/api/agents/runs/${runId}/release`, token.token, {})).status).toBe(403);

    const ended = await api<ReleaseRunResponse>('POST', `/api/agents/runs/${runId}/release`, owner.token, {});
    expect(ended.status).toBe(200);
    expect(ended.body).toEqual({ runId, deviceNotified: true });
    await dev.next('run.release', (m) => m.runId === runId);
    expect((await windowRow(runId)).releasedAt).not.toBeNull();
    // after "End": a new session with context, nothing waits any more, a second "End" is refused
    expect(await preview(runId)).toMatchObject({ mode: 'new_session', waiting: false, canEnd: false, windowEndsAt: null });
    expect((await api('POST', `/api/agents/runs/${runId}/release`, owner.token, {})).status).toBe(409);
    await dev.close();
  });

  it('a same-session continuation takes the session (and the kept worktree) over; the window ends by itself', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, [...FEATURES, 'resume_window']);
    await api('PATCH', '/api/me/settings', owner.token, { runEnd: { mode: 'end', window: '24h' } });

    const first = await deviceRun(dev, agent.id, {});
    expect(first.job.resumeWindowMs).toBe(RESUME_WINDOW_MS['24h']);
    expect((await windowRow(first.runId)).context['waitForMe']).toBeUndefined();
    // "End by itself": same session offered, but nothing waits and there is no "End"
    expect(await preview(first.runId)).toMatchObject({ mode: 'same_session', waiting: false, canEnd: true });
    expect(notices.some((n) => n.link === `/agents/runs/${first.runId}#waiting`)).toBe(false);

    const next = await deviceRun(dev, agent.id, {}, { continueOf: first.runId, text: 'now the tests' });
    expect(next.job.continuesRunId).toBe(first.runId);
    expect(next.job.prompt).toBe('now the tests');
    expect((await windowRow(first.runId)).releasedAt).not.toBeNull();
    expect(await preview(first.runId)).toMatchObject({ mode: 'new_session', windowEndsAt: null });

    // the window of the continuation ends by itself: then a new session with context
    await t.db`UPDATE agent_runs SET finished_at = now() - interval '25 hours' WHERE id = ${next.runId}`;
    expect(await preview(next.runId)).toMatchObject({ mode: 'new_session', windowEndsAt: null, canEnd: false });
    expect((await api('POST', `/api/agents/runs/${next.runId}/release`, owner.token, {})).status).toBe(409);
    await dev.close();
  });

  it("an older device keeps today's behaviour: no window recorded, no job fields, the old session rule", async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, FEATURES);
    const { runId, job } = await deviceRun(dev, agent.id, { waitForMe: true });
    expect(job.resumeWindowMs).toBeUndefined();
    expect((await windowRow(runId)).windowMs).toBeNull();
    expect(await preview(runId)).toMatchObject({ mode: 'same_session', windowEndsAt: null, waiting: false, canEnd: false });
    expect(notices.some((n) => n.link === `/agents/runs/${runId}#waiting`)).toBe(false);
    await dev.close();
  });

  it('"Wait for me" is never kept for a workflow step or from the context', async () => {
    const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
    const { agent } = await deviceAgent();
    const fromContext = await agents.runAgent(agent.id, { prompt: 'x', actingUserId: owner.user.id, context: { waitForMe: true } });
    expect((await windowRow(fromContext.runId)).context['waitForMe']).toBeUndefined();
    const step = await agents.runAgent(agent.id, { prompt: 'x', actingUserId: owner.user.id, waitForMe: true, context: { workflowRunId: crypto.randomUUID() } });
    expect((await windowRow(step.runId)).context['waitForMe']).toBeUndefined();
    const byHand = await agents.runAgent(agent.id, { prompt: 'x', actingUserId: owner.user.id, waitForMe: true });
    expect((await windowRow(byHand.runId)).context['waitForMe']).toBe(true);
  });
});

describe('pure parts (PLQ-617)', () => {
  it('runEndOf: ends by itself, 24 h by default; unknown values fall back', () => {
    expect(runEndOf(null)).toEqual({ mode: 'end', window: '24h' });
    expect(runEndOf({ runEnd: { mode: 'wait', window: '7d' } })).toEqual({ mode: 'wait', window: '7d' });
    expect(runEndOf({ runEnd: { mode: 'later' as never, window: '2h' as never } })).toEqual({ mode: 'end', window: '24h' });
  });

  it('resumeWindowEndsAt: finished + window, nothing when released or without a window', () => {
    const finishedAt = '2026-12-04T17:00:00.000Z';
    expect(resumeWindowEndsAt({ finishedAt, windowMs: 3_600_000, releasedAt: null })?.toISOString()).toBe('2026-12-04T18:00:00.000Z');
    expect(resumeWindowEndsAt({ finishedAt, windowMs: 3_600_000, releasedAt: finishedAt })).toBeNull();
    expect(resumeWindowEndsAt({ finishedAt, windowMs: null, releasedAt: null })).toBeNull();
    expect(resumeWindowEndsAt({ finishedAt: null, windowMs: 1, releasedAt: null })).toBeNull();
  });
});
