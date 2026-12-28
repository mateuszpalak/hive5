import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { z } from 'zod';
import {
  DEFAULT_FLOW_BUDGET,
  TOOL_APPROVAL_REFUSE_AFTER_MS,
  type AgentDetails,
  type AgentPermissionMode,
  type AuthTokenResponse,
  type RegisterDeviceResponse,
  type RunnerJob,
  type RunnerServerMessage,
} from '@hive/contracts';
import { createTestApp, createTestClock, installClock, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { approvalClock } from '../approvals.ts';
import { APPROVED_CALL_WINDOW_SECONDS, MAX_WAITING_QUESTIONS } from '../run/tool-gate.ts';
import type { AgentApproval } from '../types.ts';

const DEVICE_FEATURES = ['seq', 'resume', 'approvals', 'steer', 'repo_paths', 'allowed_tools'];
const DEVICE_FEATURES_BEFORE_ALLOWED_TOOLS = ['seq', 'resume', 'approvals', 'steer'];
const WRITE = 'canvas_update';
const ASKED_NAME = `mcp__hive__${WRITE}`;

let t: TestApp;
let base: string;
let pluginsDir: string;
let owner: AuthTokenResponse;
let executed: unknown[] = [];

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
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
    this.send({ t: 'hello', runnerVersion: '0.6.0', os: 'linux', protocol: 2, features });
    await waitUntil(() => this.messages.find((m) => m.t === 'hello'));
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

interface CallResult {
  text: string;
  isError: boolean;
}

async function mcpCall(job: RunnerJob, name: string, args: unknown, signal?: AbortSignal): Promise<CallResult> {
  const res = await fetch(`${base}/mcp/run`, {
    method: 'POST',
    headers: { authorization: `Bearer ${job.mcp!.token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    ...(signal ? { signal } : {}),
  });
  const body = await res.text();
  const data = body.startsWith('{')
    ? body
    : body
        .split('\n')
        .findLast((line) => line.startsWith('data: '))!
        .slice('data: '.length);
  const { result } = JSON.parse(data) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: result.content.map((c) => c.text).join('\n'), isError: result.isError === true };
}

interface StartedRun {
  runId: string;
  job: RunnerJob;
  dev: Device;
  agent: AgentDetails;
  finish(): Promise<void>;
}

async function startRun(permissions: AgentPermissionMode, options: { features?: string[]; run?: Record<string, unknown>; context?: Record<string, unknown> } = {}): Promise<StartedRun> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: `Laptop ${crypto.randomUUID().slice(0, 4)}`, os: 'linux' })).body;
  const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: `Writer ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions })).body.agent;
  const dev = new Device();
  await dev.connect(device.token, options.features ?? DEVICE_FEATURES);
  const agents = t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<{ runId: string; done: Promise<unknown> }> };
  const { runId, done } = await agents.runAgent(agent.id, { prompt: 'Update the canvas', actingUserId: owner.user.id, context: options.context ?? {}, ...options.run });
  const job = await waitUntil(() => dev.messages.flatMap((m) => (m.t === 'run.start' && m.job.runId === runId ? [m.job] : []))[0]);
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  return {
    runId,
    job,
    dev,
    agent,
    finish: async () => {
      dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null, providerSessionId: `sess-${runId}` });
      await done;
      await t.bus.idle();
      await dev.close();
    },
  };
}

const approvalsOf = (runId: string) => t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE run_id = ${runId} ORDER BY created_at`;
const pendingOf = async (runId: string) => (await approvalsOf(runId)).filter((a) => a.status === 'pending');
const asked = (runId: string) => waitUntil(async () => (await pendingOf(runId))[0], { message: `run ${runId} did not ask` });
const decide = (id: string, decision: 'approve' | 'reject', extra: Record<string, unknown> = {}) => api('POST', `/api/agents/approvals/${id}`, { decision, ...extra });

async function approvedByCli(run: StartedRun, input: unknown, decision: 'approve' | 'reject' = 'approve'): Promise<string> {
  const requestId = `ap_${crypto.randomUUID()}`;
  run.dev.send({ t: 'run.approval.request', runId: run.runId, requestId, tool: ASKED_NAME, input, title: `Tool ${WRITE} (hive)` });
  const answer = () => run.dev.messages.find((m) => m.t === 'run.approval.decision' && m.requestId === requestId) as { decision: string } | undefined;
  const pending = await waitUntil(async () => answer() ?? (await pendingOf(run.runId))[0]);
  if ('id' in pending) await decide(pending.id, decision);
  return (await waitUntil(answer)).decision;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  t.services.provide('canvas', {
    agentTools: () => [
      { name: 'canvas_get', description: 'Read', readOnly: true, inputSchema: z.object({}), handler: async () => ({ content: 'board' }) },
      {
        name: WRITE,
        description: 'Write',
        inputSchema: z.object({ item_text: z.string(), description: z.string().default(''), style: z.object({ line_width: z.number().default(1) }).optional() }),
        handler: async (input: unknown) => {
          executed.push(input);
          return { content: 'written' };
        },
      },
      {
        name: 'canvas_note',
        description: 'Note',
        inputSchema: z.object({ text: z.string(), description: z.string().default('') }),
        handler: async (input: unknown) => {
          executed.push(input);
          return { content: 'noted' };
        },
      },
    ],
  } as never);
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@run-mcp-approval.test', 'Ola');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  executed = [];
});

describe('a call on /mcp/run needs the approval the run would ask for (PLQ-897)', { timeout: 30_000 }, () => {
  it.each([
    ['a current device', DEVICE_FEATURES],
    ['a device without allowed_tools', DEVICE_FEATURES_BEFORE_ALLOWED_TOOLS],
  ])('%s: a direct call of a writing tool waits for a person and runs once after the approval', async (_name, features) => {
    const run = await startRun('ask_first', { features });
    const call = mcpCall(run.job, WRITE, { item_text: 'a' });
    const question = await asked(run.runId);
    expect(question).toMatchObject({ kind: 'tool', tool: ASKED_NAME, title: `Tool ${WRITE} (hive)`, actingUserId: owner.user.id });
    expect(executed).toEqual([]);
    expect((await decide(question.id, 'approve')).status).toBe(200);
    expect(await call).toEqual({ text: 'written', isError: false });
    expect(executed).toHaveLength(1);

    const again = mcpCall(run.job, WRITE, { item_text: 'a' });
    const second = await asked(run.runId);
    expect(second.id).not.toBe(question.id);
    await decide(second.id, 'reject', { comment: 'once is enough' });
    const refused = await again;
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('once is enough');
    expect(executed).toHaveLength(1);
    await run.finish();
  });

  it('a call the CLI asked about runs without a second question, only once and only with that input', async () => {
    const run = await startRun('ask_first');
    const input = { item_text: 'a', style: { line_width: 2 } };
    expect(await approvedByCli(run, input)).toBe('allow');
    expect(await approvalsOf(run.runId)).toHaveLength(1);

    const other = mcpCall(run.job, WRITE, { ...input, description: 'something else' });
    const question = await asked(run.runId);
    await decide(question.id, 'reject');
    expect((await other).isError).toBe(true);
    expect(executed).toEqual([]);

    expect(await mcpCall(run.job, WRITE, input)).toEqual({ text: 'written', isError: false });
    expect(executed).toEqual([{ ...input, description: '' }]);
    expect(await approvalsOf(run.runId)).toHaveLength(2);

    const replay = mcpCall(run.job, WRITE, input);
    await decide((await asked(run.runId)).id, 'reject');
    expect((await replay).isError).toBe(true);
    expect(executed).toHaveLength(1);
    await run.finish();
  });

  it('two identical calls at once share no approval', async () => {
    const run = await startRun('ask_first');
    await approvedByCli(run, { item_text: 'a' });
    const calls = [mcpCall(run.job, WRITE, { item_text: 'a' }), mcpCall(run.job, WRITE, { item_text: 'a' })];
    await decide((await asked(run.runId)).id, 'reject');
    expect((await Promise.all(calls)).map((c) => c.isError).sort()).toEqual([false, true]);
    expect(executed).toHaveLength(1);
    await run.finish();
  });

  it('a call the person refused in the CLI is asked about again, not let through', async () => {
    const run = await startRun('ask_first');
    expect(await approvedByCli(run, { item_text: 'a' }, 'reject')).toBe('deny');
    const call = mcpCall(run.job, WRITE, { item_text: 'a' });
    await decide((await asked(run.runId)).id, 'reject');
    expect((await call).isError).toBe(true);
    expect(executed).toEqual([]);
    await run.finish();
  });

  it('an approval nobody used within the window lets nothing through', async () => {
    const run = await startRun('ask_first');
    await approvedByCli(run, { item_text: 'a' });
    await t.db`UPDATE agent_approvals SET decided_at = now() - make_interval(secs => ${APPROVED_CALL_WINDOW_SECONDS + 1}) WHERE run_id = ${run.runId}`;
    const call = mcpCall(run.job, WRITE, { item_text: 'a' });
    await decide((await asked(run.runId)).id, 'reject');
    expect((await call).isError).toBe(true);
    expect(executed).toEqual([]);
    await run.finish();
  });

  it('an approval of one run lets nothing through in another run', async () => {
    const approved = await startRun('ask_first');
    const other = await startRun('ask_first');
    await approvedByCli(approved, { item_text: 'a' });
    const call = mcpCall(other.job, WRITE, { item_text: 'a' });
    await decide((await asked(other.runId)).id, 'reject');
    expect((await call).isError).toBe(true);
    expect(executed).toEqual([]);
    await approved.finish();
    await other.finish();
  });

  it('read-only tools ask nothing and request_approval asks its own question once', async () => {
    const run = await startRun('ask_first');
    expect(await mcpCall(run.job, 'canvas_get', {})).toEqual({ text: 'board', isError: false });
    expect(await approvalsOf(run.runId)).toEqual([]);
    const call = mcpCall(run.job, 'request_approval', { title: 'Ship it?' });
    const question = await asked(run.runId);
    expect(question).toMatchObject({ kind: 'request', title: 'Ship it?' });
    await decide(question.id, 'approve');
    expect((await call).text).toContain('approved');
    expect(await approvalsOf(run.runId)).toHaveLength(1);
    await run.finish();
  });

  it('an "always allow" rule covers the direct call and the CLI call, one use each', async () => {
    const run = await startRun('ask_first');
    const first = mcpCall(run.job, WRITE, { item_text: 'a' });
    const question = await asked(run.runId);
    expect((await decide(question.id, 'approve', { rule: { key: `mcp_tool:${ASKED_NAME}`, scope: 'agent' } })).status).toBe(200);
    expect((await first).isError).toBe(false);

    expect((await mcpCall(run.job, WRITE, { item_text: 'b' })).isError).toBe(false);
    expect(await approvedByCli(run, { item_text: 'c' })).toBe('allow');
    expect((await mcpCall(run.job, WRITE, { item_text: 'c' })).isError).toBe(false);
    const rows = await approvalsOf(run.runId);
    expect(rows.map((r) => r.status)).toEqual(['approved', 'approved', 'approved']);
    const [rule] = await t.db<{ useCount: number }[]>`SELECT use_count FROM agent_permission_rules WHERE agent_id = ${run.agent.id}`;
    expect(rule!.useCount).toBe(2);
    await run.finish();
  });

  it('the autonomy level Auto decides a direct low-risk call and records it', async () => {
    const run = await startRun('ask_first');
    expect((await api('PUT', '/api/agents/autonomy', { scope: 'run', scopeId: run.runId, level: 'auto' })).status).toBe(200);
    expect((await mcpCall(run.job, WRITE, { item_text: 'a' })).isError).toBe(false);
    expect(await approvalsOf(run.runId)).toMatchObject([{ status: 'approved', decidedBy: null, autonomyLevel: 'auto' }]);
    await run.finish();
  });

  it('an agent with full access is not asked', async () => {
    const run = await startRun('full');
    expect((await mcpCall(run.job, WRITE, { item_text: 'a' })).isError).toBe(false);
    expect(await approvalsOf(run.runId)).toEqual([]);
    await run.finish();
  });

  it('a planning run and a read-only agent are refused without a question', async () => {
    const planning = await startRun('ask_first', { context: { planFirst: true } });
    const readOnly = await startRun('read_only');
    for (const run of [planning, readOnly]) {
      expect((await mcpCall(run.job, WRITE, { item_text: 'a' })).isError).toBe(true);
      expect(await approvalsOf(run.runId)).toEqual([]);
      await run.dev.close();
    }
    expect(executed).toEqual([]);
  });

  it('a caller that hangs up withdraws its question, and nothing runs', async () => {
    const run = await startRun('ask_first');
    const abort = new AbortController();
    const call = mcpCall(run.job, WRITE, { item_text: 'a' }, abort.signal).catch(() => 'closed');
    const question = await asked(run.runId);
    abort.abort();
    expect(await call).toBe('closed');
    await waitUntil(async () => (await approvalsOf(run.runId))[0]!.status === 'cancelled');
    expect((await decide(question.id, 'approve')).status).toBe(400);
    expect(executed).toEqual([]);
    await run.finish();
  });

  it('a run cannot flood a person with questions', async () => {
    const run = await startRun('ask_first');
    const calls = Array.from({ length: MAX_WAITING_QUESTIONS }, (_, i) => mcpCall(run.job, WRITE, { item_text: `q${i}` }));
    await waitUntil(async () => (await pendingOf(run.runId)).length === MAX_WAITING_QUESTIONS);
    const refused = await mcpCall(run.job, WRITE, { item_text: 'one more' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('already wait');
    for (const a of await pendingOf(run.runId)) await decide(a.id, 'reject');
    await Promise.all(calls);
    expect(executed).toEqual([]);
    await run.finish();
  });

  it('"refuse after 15 minutes" refuses a direct call nobody answered', async () => {
    const clock = createTestClock();
    const restore = installClock(approvalClock, clock);
    try {
      const run = await startRun('ask_first', {
        run: {
          longFlow: {
            via: 'agent_page',
            enabledBy: owner.user.id,
            settings: { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, planFirstAtStart: false, toolApprovalPolicy: 'refuse_after_15m' },
          },
        },
      });
      const call = mcpCall(run.job, WRITE, { item_text: 'a' });
      await asked(run.runId);
      await waitUntil(() => clock.pending().length === 1);
      clock.advance(TOOL_APPROVAL_REFUSE_AFTER_MS);
      const refused = await call;
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('Nobody was available');
      expect(executed).toEqual([]);
      await run.finish();
    } finally {
      restore();
    }
  });

  it('"Approve and finish" allows the refused Hive5 call once, not one with another description', async () => {
    const refusedIn = await startRun('ask_first');
    const refusedCall = mcpCall(refusedIn.job, 'canvas_note', { text: 'a', description: 'agreed' });
    const refusal = await asked(refusedIn.runId);
    await decide(refusal.id, 'reject');
    await refusedCall;
    const run = await startRun('ask_first');
    await t.db`
      INSERT INTO agent_tool_refusals (org_id, run_id, agent_id, approval_id, principal_id, waited_ms, finish_by, finish_at, finish_request_id, finish_run_id)
      VALUES (${refusal.orgId}, ${refusedIn.runId}, ${refusedIn.agent.id}, ${refusal.id}, ${owner.user.id}, 1, ${owner.user.id}, now(), 'click-1', ${run.runId})`;

    const changed = mcpCall(run.job, 'canvas_note', { text: 'a', description: 'something else' });
    await decide((await asked(run.runId)).id, 'reject');
    expect((await changed).isError).toBe(true);
    expect((await mcpCall(run.job, 'canvas_note', { text: 'a', description: 'agreed' })).text).toBe('noted');
    const again = mcpCall(run.job, 'canvas_note', { text: 'a', description: 'agreed' });
    await decide((await asked(run.runId)).id, 'reject');
    expect((await again).isError).toBe(true);
    expect(executed).toEqual([{ text: 'a', description: 'agreed' }]);
    await refusedIn.finish();
    await run.finish();
  });
});
