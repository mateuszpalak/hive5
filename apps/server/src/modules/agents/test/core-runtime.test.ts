import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import type { AuthTokenResponse, CoreSessionStatus } from '@hive/contracts';
import { Hive5CoreClient, type SessionStartParams } from '@hive/hive5-core-client';
import { FakeCore, type FakeAgentScript } from '@hive/hive5-core-client/fake';
import { buildApp, type HiveApp } from '../../../app.ts';
import { loadConfig, type HiveConfig } from '../../../core/config.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestDatabase, dropDatabase } from '../../../../test/test-db.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLAN §4b / docs/HIVE5-CORE.md §11: server runs executed by the hive5-core daemon (FakeCore on a
 * unix socket): session spec (isolation, clean env, run MCP), events, approvals, steer, the run
 * MCP endpoint, and re-attaching after a hive-server restart.
 */

let base: string;
let pluginsDir: string;
let catalogDir: string;
let socketPath: string;
let core: FakeCore;
let script: FakeAgentScript;
let databaseUrl: string;
let config: HiveConfig;

async function startApp(): Promise<HiveApp> {
  const hive = await buildApp({ config, log: createLogger({ level: process.env['TEST_LOG_LEVEL'] ?? 'silent' }), modules: ['agents'] });
  return hive;
}

let app: HiveApp;
let user: AuthTokenResponse;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
async function api<T = unknown>(method: string, url: string, payload?: unknown, a = app): Promise<{ status: number; body: T }> {
  const res = await a.app.inject({ method: method as 'GET', url, headers: bearer(user.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const runOf = async (runId: string, a = app) =>
  (await api<{ run: AgentRunDetails & { runtime?: string }; events: PersistedRunEvent[]; approvals: AgentApproval[] }>('GET', `/api/agents/runs/${runId}`, undefined, a)).body;
const startParams = () => core.calls.filter((c) => c.method === 'session.start').map((c) => c.params as SessionStartParams & { kind: 'agent' });

/**
 * PLQ-531: assert the status of the run's core session; on failure the message says what the
 * daemon and the server saw at that moment. The daemon state is captured synchronously before any
 * await; nothing extra is computed or awaited when the assertion passes.
 */
async function expectCoreSessionStatus(runId: string, expected: CoreSessionStatus) {
  const session = core.sessions().find((s) => s.labels['hive.runId'] === runId);
  if (session?.status === expected) return session;
  const clip = (v: unknown, max = 200) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > max ? `${s.slice(0, max)}...` : s;
  };
  const tail = (xs: string[], n: number) => (xs.length === 0 ? ['  (none)'] : xs.length > n ? [`  (${xs.length - n} earlier omitted)`, ...xs.slice(-n)] : xs);
  const lines = [
    `core session for hive.runId=${runId}: ${session ? `found ${session.id}, status=${session.status} (${session.statusReason ?? '-'}), lifecycle=${session.lifecycle}, turnInProgress=${String(session.agent?.turnInProgress)}, pendingApprovals=${session.pendingApprovals.length}` : 'NOT FOUND'}`,
    'all core sessions:',
    ...tail(
      core.sessions().map((s) => `  ${s.id} runId=${s.labels['hive.runId'] ?? '-'} status=${s.status} lifecycle=${s.lifecycle}`),
      20,
    ),
    `daemon calls for this run (index in core.calls = arrival order):`,
    ...tail(
      core.calls
        .map((c, i) => ({ ...c, i, p: c.params as { sessionId?: string; labels?: Record<string, string> } | null }))
        .filter((c) => (session && c.p?.sessionId === session.id) || (c.method === 'session.start' && c.p?.labels?.['hive.runId'] === runId))
        .map((c) => `  [${c.i}/${core.calls.length}] ${c.method} ${clip(c.params, c.method === 'session.start' ? 80 : 200)}`),
      30,
    ),
  ];
  if (session) {
    lines.push(
      `journal for ${session.id} (without agent.event / session.created / session.updated):`,
      ...tail(
        core.journal
          .filter((e) => e.sessionId === session.id && e.type !== 'agent.event' && e.type !== 'session.created' && e.type !== 'session.updated')
          .map((e) => {
            const d = e.data as Record<string, unknown>;
            const what = e.type === 'session.status' ? `${String(d['previous'])} -> ${String(d['status'])} (${String(d['reason'] ?? '-')}) lifecycle=${String(d['lifecycle'])}` : clip(e.data);
            return `  #${e.seq} ${e.ts} ${e.type} ${what}`;
          }),
        40,
      ),
    );
  }
  try {
    const r = await runOf(runId);
    lines.push(
      `server run: status=${r.run.status} error=${r.run.error ?? '-'}`,
      `server approvals: ${clip(
        r.approvals.map((a) => ({ id: a.id, status: a.status, title: a.title })),
        600,
      )}`,
      `server events (last 10): ${r.events
        .slice(-10)
        .map((e) => e.type)
        .join(', ')}`,
    );
  } catch (err) {
    lines.push(`server run: could not read (${String(err)})`);
  }
  expect(session?.status, `PLQ-531 diagnostics\n${lines.join('\n')}\n`).toBe(expected);
  return session!;
}

async function createAgent(input: Record<string, unknown> = {}): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Core', permissions: 'ask_first', ...input });
  expect(res.status).toBe(201);
  return res.body.agent;
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'hc-'));
  socketPath = join(base, 'core.sock');
  core = new FakeCore({ agentScript: (t) => script(t) });
  await core.listen(socketPath);
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive5-core-catalog-'));
  databaseUrl = await createTestDatabase(inject('hiveTemplateDbUrl'));
  config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    ALLOW_DEV_LOGIN: '1',
    SESSION_SECRET: 'test-secret-test-secret-test-secret-123',
    HIVE_BASE_URL: 'https://hive.example',
    HIVE_DATA_DIR: join(base, 'data'),
    HIVE_WEB_DIST: 'does-not-exist',
    HIVE_PLUGINS_DIR: pluginsDir,
    HIVE_CATALOG_DIR: catalogDir,
    LOG_LEVEL: 'silent',
    HIVE_AGENT_RUNTIME: 'core',
    // D60 (PLQ-573): server runs need the transitional server mode
    HIVE_LEGACY_SERVER_RUNTIME: '1',
    HIVE5_CORE_SOCKET: socketPath,
  });
  app = await startApp();
  const res = await app.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'rdzen@example.com', name: 'Core', client: 'desktop' } });
  user = res.json() as AuthTokenResponse;
  fakeState().connected = true;
});

afterEach(() => {
  script = async (t) => {
    t.text(`Echo: ${t.input}`);
    return { result: `Echo: ${t.input}` };
  };
});

afterAll(async () => {
  await app?.close();
  await core?.close();
  await dropDatabase(databaseUrl);
  await rm(base, { recursive: true, force: true });
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('hive5-core server runtime', () => {
  it('reports the runtime', async () => {
    // PLQ-556 (D53): the fake daemon has no bubblewrap, so server runs get no sandbox
    expect((await api<{ server: string; sandbox: string }>('GET', '/api/agents/runtime')).body).toEqual({ server: 'core', sandbox: 'none', serverAgents: true });
  });

  it('runs a turn as an isolated hive5-core session with a clean env and the run MCP', async () => {
    script = async (t) => {
      t.emit({ type: 'thinking', text: 'Analysis' });
      t.text('Done!');
      t.emit({ type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } });
      t.emit({
        type: 'rate_limit',
        limits: { provider: 'claude', windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 42, resetsAt: null }], fetchedAt: new Date().toISOString(), stale: false },
      });
      return { result: 'Done!', usage: { inputTokens: 5, outputTokens: 2 } };
    };
    const agent = await createAgent();
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Do it' });
    expect(started.status).toBe(201);
    // the runtime is decided before the row is returned
    expect(started.body.run.runtime).toBe('core');
    const runId = started.body.run.id;
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.run.result).toBe('Done!');
    expect(done.run.runtime).toBe('core');
    // PLQ-556: the run records the sandbox its session actually got
    expect(done.run.sandbox).toBe('none');
    expect(done.run.usage).toMatchObject({ inputTokens: 5, outputTokens: 2 });
    // limits pushed by the core session become the acting user's latest limits
    const latest = await waitFor(async () => (await app.services.get('providers').latestLimits([user.user.id], 'claude')).get(user.user.id) ?? null);
    expect(latest.windows).toEqual([expect.objectContaining({ id: 'five_hour', usedPercent: 42 })]);
    const types = done.events.map((e) => e.type);
    expect(types).toContain('thinking');
    expect(types).toContain('message');
    expect(types.at(-1)).toBe('done');

    const params = startParams().at(-1)!;
    expect(params.kind).toBe('agent');
    expect(params.idempotencyKey).toBe(runId);
    expect(params.labels).toMatchObject({ 'hive.runId': runId, 'hive.agentId': agent.id, 'hive.userId': user.user.id, 'hive.source': 'server' });
    expect(params.cwd).toBe(join(config.dataDir, 'workspaces', 'agents', agent.id, 'users', user.user.id));
    expect(params.isolation).toMatchObject({ runAsKey: `user:${user.user.id}`, sandbox: 'auto' });
    expect(params.agent.permissionMode).toBe('ask_first');
    expect(params.agent.claudeConfigDir).toBe(join(config.dataDir, 'users', user.user.id, 'claude'));
    // PLQ-436: an interrupted turn waits for "Continue" instead of resuming by itself
    expect(params.agent.recoveryPrompt).toBeUndefined();
    // no settings files (repository hooks / permission rules never load)
    expect(params.agent.settingSources).toEqual([]);
    expect(params.agent.systemPrompt).toContain('Core');
    expect(params.agent.allowedTools).toContain('mcp__hive__search_knowledge');
    expect(params.agent.allowedTools).not.toContain('mcp__hive__create_task');
    const hive = params.agent.mcpServers?.['hive'];
    expect(hive).toMatchObject({ type: 'http', url: `http://127.0.0.1:${config.port}/mcp/run` });
    expect((hive as { headers: Record<string, string> }).headers['Authorization']).toMatch(/^Bearer hive_run_/);
    // no server secrets in the session env
    expect(Object.keys(params.env ?? {})).not.toEqual(expect.arrayContaining(['DATABASE_URL']));
    expect(JSON.stringify(params)).not.toContain(config.sessionSecret);
    // the session is closed after the run (transcript kept)
    await waitFor(() => core.calls.some((c) => c.method === 'session.kill' && (c.params as { sessionId: string }).sessionId === core.sessions().find((s) => s.labels['hive.runId'] === runId)?.id));
  });

  it('runAgent with the same idempotency key returns the same run (also after it finished)', async () => {
    const agent = await createAgent();
    const svc = app.services.agents;
    const [a, b] = await Promise.all([
      svc.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey: 'wf:1:step:1' }),
      svc.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey: 'wf:1:step:1' }),
    ]);
    expect(a.runId).toBe(b.runId);
    const res = await a.done;
    expect(res.status).toBe('succeeded');
    const again = await svc.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey: 'wf:1:step:1' });
    expect(again.runId).toBe(a.runId);
    expect(await again.done).toMatchObject({ status: 'succeeded', result: 'Echo: Step 1' });
    const other = await svc.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey: 'wf:1:step:2' });
    expect(other.runId).not.toBe(a.runId);
    await other.done;
    expect(startParams().filter((p) => p.labels?.['hive.agentId'] === agent.id)).toHaveLength(2);
  });

  it('serves exactly the run tools on /mcp/run while the run is active', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    script = async () => {
      await gate;
      return { result: 'ok' };
    };
    const agent = await createAgent({ permissions: 'full' });
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'MCP' })).body.run.id;
    await waitFor(() => startParams().find((p) => p.idempotencyKey === runId));
    const auth = (startParams().find((p) => p.idempotencyKey === runId)!.agent.mcpServers!['hive'] as { headers: Record<string, string> }).headers['Authorization']!;
    const rpc = async (body: unknown, authorization = auth) => {
      const res = await app.app.inject({
        method: 'POST',
        url: '/mcp/run',
        headers: { authorization, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        payload: body as object,
      });
      return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null };
    };
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'Bearer hive_run_nope')).status).toBe(401);
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    expect(init.status).toBe(200);
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const names = ((list.body?.['result'] as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['search_knowledge', 'create_task', 'request_approval']));
    const call = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'recall', arguments: { query: 'x' } } });
    expect(call.status).toBe(200);
    expect(JSON.stringify(call.body)).toContain('is not available');
    // PLQ-432: a tool that waits for a person answers as an SSE stream (keepalive comments while it waits)
    const waiting = app.app.inject({
      method: 'POST',
      url: '/mcp/run',
      headers: { authorization: auth, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      payload: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'request_approval', arguments: { title: 'Deploy?', detail: 'prod' } } },
    });
    const asked = await waitFor(async () => (await runOf(runId)).approvals.find((x) => x.title === 'Deploy?'));
    expect((await api('POST', `/api/agents/approvals/${asked.id}`, { decision: 'approve' })).status).toBe(200);
    const streamed = await waiting;
    expect(streamed.headers['content-type']).toContain('text/event-stream');
    expect(streamed.body).toMatch(/^event: message\ndata: .*approved/m);
    release();
    await waitFor(async () => (await runOf(runId)).run.status === 'succeeded');
    expect((await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} })).status).toBe(410);
  });

  it('relays ask-first approvals to the run requester and answers the daemon', async () => {
    script = async (t) => {
      const res = await t.requestApproval({ tool: 'Bash', input: { command: 'npm test' }, title: 'Run command: npm test' });
      return { result: res.decision };
    };
    const agent = await createAgent();
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Tests' })).body.run.id;
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'blocked' && r.approvals.length ? r : null;
    });
    const approval = blocked.approvals[0]!;
    expect(approval).toMatchObject({ kind: 'tool', tool: 'Bash', title: 'Run command: npm test' });
    expect(blocked.events.some((e) => e.type === 'approval_request')).toBe(true);
    const session = await expectCoreSessionStatus(runId, 'blocked');

    expect((await api('POST', `/api/agents/approvals/${approval.id}`, { decision: 'approve' })).status).toBe(200);
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.run.result).toBe('allow');
    const approve = core.calls.find((c) => c.method === 'session.approve' && (c.params as { sessionId: string }).sessionId === session.id);
    expect(approve?.params).toMatchObject({ decision: 'allow', decidedBy: `user:${user.user.id}` });
  });

  it('steers and cancels a running core session', async () => {
    script = async (t) => {
      const steer = await t.nextSteer();
      t.text(`Correction: ${steer}`);
      await t.sleep(10_000);
      return { result: 'never' };
    };
    const agent = await createAgent({ permissions: 'full' });
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Long' })).body.run.id;
    await waitFor(() => core.sessions().find((s) => s.labels['hive.runId'] === runId && s.agent?.turnInProgress));
    expect((await api('POST', `/api/agents/runs/${runId}/steer`, { text: 'use TypeScript' })).status).toBe(200);
    await waitFor(async () => (await runOf(runId)).events.some((e) => e.type === 'message' && JSON.stringify(e.data).includes('Correction: use TypeScript')));
    // the correction itself is in the run history and the audit log
    const steered = (await runOf(runId)).events.find((e) => e.type === 'user_message');
    expect(steered?.data).toMatchObject({ type: 'user_message', text: 'use TypeScript', mode: 'steer', authorId: user.user.id });
    const [audit] = await app.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${runId} AND action = 'agent.run.steered'`;
    expect(audit?.action).toBe('agent.run.steered');
    expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
    const r = await waitFor(async () => {
      const x = await runOf(runId);
      return x.run.status === 'cancelled' ? x : null;
    });
    expect(r.run.error).toMatch(/Cancelled by/);
  });

  it('keeps hive5-core runs alive across a hive-server restart and re-attaches them', async () => {
    let approvalAsked = false;
    script = async (t) => {
      const first = await t.requestApproval({ tool: 'Write', input: { file_path: 'a.ts' }, title: 'Write file a.ts' });
      approvalAsked = true;
      t.text(`decision: ${first.decision}`);
      const steer = await t.nextSteer();
      t.text(`after restart: ${steer}`);
      return { result: `end (${steer})` };
    };
    const agent = await createAgent();
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Survive the restart' })).body.run.id;
    const before = await waitFor(async () => {
      const r = await runOf(runId);
      return r.approvals.length ? r : null;
    });
    const eventsBefore = before.events.length;

    // hive-server goes down; the session keeps waiting for the approval in the daemon
    await app.close();
    app = await startApp();
    const after = await runOf(runId);
    expect(after.run.status).toBe('blocked');
    expect(after.approvals.map((a) => a.id)).toEqual([before.approvals[0]!.id]);

    expect((await api('POST', `/api/agents/approvals/${before.approvals[0]!.id}`, { decision: 'approve' })).status).toBe(200);
    await waitFor(() => approvalAsked);
    await waitFor(async () => (await runOf(runId)).run.status === 'running');

    // events produced while hive-server is down are replayed after the next restart
    await app.close();
    const direct = await Hive5CoreClient.connect({ socketPath, clientName: 'test', clientVersion: '0' });
    const session = core.sessions().find((s) => s.labels['hive.runId'] === runId)!;
    await direct.steer(session.id, 'continue');
    await waitFor(() => core.sessions().find((s) => s.id === session.id)?.agent?.turnInProgress === false);
    await direct.close();
    app = await startApp();

    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.status === 'succeeded' ? r : null;
    });
    expect(done.run.result).toBe('end (continue)');
    const messages = done.events.filter((e) => e.type === 'message').map((e) => (e.data as { text: string }).text);
    expect(messages).toEqual(['decision: allow', 'after restart: continue']);
    // no duplicates from replay
    expect(new Set(done.events.map((e) => e.seq)).size).toBe(done.events.length);
    expect(done.events.length).toBeGreaterThan(eventsBefore);
  });

  it('fails re-attached runs whose session vanished', async () => {
    script = async (t) => {
      await t.nextSteer();
      return { result: 'x' };
    };
    const agent = await createAgent({ permissions: 'full' });
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'I will vanish' })).body.run.id;
    const session = await waitFor(() => core.sessions().find((s) => s.labels['hive.runId'] === runId && s.agent?.turnInProgress));
    await app.close();
    const direct = await Hive5CoreClient.connect({ socketPath, clientName: 'test', clientVersion: '0' });
    await direct.kill({ sessionId: session.id, remove: true });
    await direct.close();
    app = await startApp();
    const r = await waitFor(async () => {
      const x = await runOf(runId);
      return x.run.status === 'failed' ? x : null;
    }, 8000);
    expect(r.run.error).toMatch(/removed|lost/);
  });
});
