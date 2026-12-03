import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeProvenance, payerBlockReason, RUN_TRIGGER_KINDS, type AgentsRuntimeResponse, type AuthTokenResponse, type LimitPause } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import * as repo from '../repo.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';

/**
 * PLQ-575 (D60 h2): with the transitional server mode off (`HIVE_LEGACY_SERVER_RUNTIME` unset or
 * not `1`, the default) the server starts no agent session at all: neither the in-process Agent SDK
 * (the fake provider plugin records every `createSession`) nor a Hive5 Core session (the app is
 * pointed at a unix socket of this test, with `HIVE_AGENT_RUNTIME=core`, and the socket counts every
 * connection). Every start source (person, schedule, webhook, event, another agent, workflow), every
 * runner choice, a custom `cwd`, the "Continue" of a server run recorded before the mode was turned
 * off, "Move to the server" and the quick judge are tried; none of them reaches a server runtime.
 */

let t: TestApp;
let ola: AuthTokenResponse;
let pluginsDir: string;
let socketDir: string;
let core: Server;
const coreConnections: Socket[] = [];

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, ola.token)).body.run;
const finished = (runId: string) => waitFor(async () => ((await runOf(runId)).finishedAt ? runOf(runId) : null));

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  socketDir = await mkdtemp(join(tmpdir(), 'hive-runtime-off-'));
  const socketPath = join(socketDir, 'hive5-core.sock');
  core = createServer((socket) => {
    coreConnections.push(socket);
    socket.destroy();
  });
  await new Promise<void>((resolve) => core.listen(socketPath, resolve));
  t = await createTestApp({
    modules: ['agents', 'runners'],
    // `core` would require the daemon and connect at boot to re-attach its sessions; the server mode
    // being off must win over it
    env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'core', HIVE5_CORE_SOCKET: socketPath, HIVE_LEGACY_SERVER_RUNTIME: '0' },
  });
  ola = await t.login('ola@example.com', 'Ola');
  fakeState().connected = true;
  fakeState().sessions.length = 0;
});

afterAll(async () => {
  await t?.close();
  await new Promise<void>((resolve) => core.close(() => resolve()));
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(socketDir, { recursive: true, force: true });
});

const noServerSession = () => {
  expect(fakeState().sessions).toHaveLength(0);
  expect(coreConnections).toHaveLength(0);
};

describe('server runtime off (PLQ-575, D60 h2)', () => {
  it('reports the server runtime as off without asking the daemon', async () => {
    const res = await api<AgentsRuntimeResponse>('GET', '/api/agents/runtime', ola.token);
    expect(res.body).toEqual({ server: 'off', sandbox: 'none', serverAgents: false });
    noServerSession();
  });

  it('starts no server session for any start source and any runner choice', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Nowhere', runnerTarget: 'server' })).body.agent;
    const agents = t.services.agents;
    const ids: string[] = [];
    for (const kind of RUN_TRIGGER_KINDS) {
      for (const runnerTarget of [undefined, 'server', 'my-device']) {
        const handle = await agents.runAgent(agent.id, {
          prompt: `hi from ${kind}`,
          actingUserId: ola.user.id,
          context: { provenance: makeProvenance(kind, { actorId: ola.user.id, ownerId: ola.user.id }) },
          ...(runnerTarget ? { runnerTarget } : {}),
        });
        ids.push(handle.runId);
      }
    }
    // a custom working directory used to force the in-process runtime
    ids.push((await agents.runAgent(agent.id, { prompt: 'in a cwd', actingUserId: ola.user.id, cwd: socketDir })).runId);
    // a workflow step and an automation wait in the workflow queue; nothing changes for them
    ids.push((await agents.runAgent(agent.id, { prompt: 'a step', actingUserId: ola.user.id, context: { workflowRunId: crypto.randomUUID() } })).runId);
    for (const id of ids) {
      const run = await finished(id);
      expect(run.status).toBe('failed');
      expect(payerBlockReason(run.error)).toBe('no_runner');
    }
    noServerSession();
  });

  it('"Continue" of a server run recorded before the mode was turned off fails with "Hand off…"', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Legacy' })).body.agent;
    // a run the server ran before the upgrade, interrupted by the restart into this version
    const row = await repo.insertRun(t.db, {
      agentId: agent.id,
      orgId: agent.orgId,
      actingUserId: ola.user.id,
      prompt: 'old work',
      context: {},
      provider: 'claude',
      model: null,
      runner: 'server',
      runtime: 'core',
    });
    await t.db`UPDATE agent_runs SET status = 'running' WHERE id = ${row.id}`;
    const recovered = await repo.recoverRestartedRuns(t.db, []);
    expect(recovered.pauseIds).toHaveLength(1);
    const pause = (await api<{ pause: LimitPause }>('GET', `/api/agents/runs/${row.id}/limit-pause`, ola.token)).body.pause;
    expect(pause.reason).toBe('restart');
    expect((await api('POST', `/api/agents/limit-pauses/${pause.id}/decide`, ola.token, { action: 'continue' })).status).toBe(200);
    const run = await finished(row.id);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Agents do not run on this server any more/);
    expect(payerBlockReason(run.error)).toBe('no_runner');
    noServerSession();
  });

  it('refuses "Move to the server"', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ola.token, { name: 'Waiting' })).body.agent;
    const row = await repo.insertRun(t.db, {
      agentId: agent.id,
      orgId: agent.orgId,
      actingUserId: ola.user.id,
      prompt: 'waits',
      context: {},
      provider: 'claude',
      model: null,
      runner: 'my-device',
      runtime: 'device',
    });
    await t.db`UPDATE agent_runs SET status = 'waiting_for_runner' WHERE id = ${row.id}`;
    const res = await api<{ code?: string }>('POST', `/api/agents/runs/${row.id}/move-to-server`, ola.token);
    expect(res.status).toBe(409);
    noServerSession();
  });

  it('the quick judge makes no call on the server for a payer without a device', async () => {
    const judge = t.services.agents.quickJudge!;
    const orgId = (await t.db<{ id: string }[]>`SELECT org_id AS id FROM agents LIMIT 1`)[0]!.id;
    const out = await judge({ orgId, payerUserId: ola.user.id, system: 'Answer yes or no.', prompt: 'Is this a test?' });
    expect(out).toMatchObject({ ok: false, reason: 'no_device' });
    noServerSession();
  });
});
