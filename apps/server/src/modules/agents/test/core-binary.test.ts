import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AuthTokenResponse, Device, RegisterDeviceResponse } from '@hive/contracts';
import { Hive5CoreClient } from '@hive/hive5-core-client';
import { buildApp, type HiveApp } from '../../../app.ts';
import { loadConfig } from '../../../core/config.ts';
import { createLogger } from '../../../core/logger.ts';
import { REPO_ROOT } from '../../../core/config.ts';
import { createTestDatabase, dropDatabase } from '../../../../test/test-db.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * Conformance with the real `hive5-core` daemon (docs/HIVE5-CORE.md §14): runs only when
 * HIVE5_CORE_BIN points at a built binary; Claude is the crate's fake CLI (tests/fake_claude.py).
 *
 *   cargo build --manifest-path crates/hive5-core/Cargo.toml
 *   HIVE5_CORE_BIN=crates/hive5-core/target/debug/hive5-core npx vitest run apps/server/src/modules/agents/test/core-binary.test.ts
 */

const bin = process.env['HIVE5_CORE_BIN'];
const fakeClaude = join(REPO_ROOT, 'crates/hive5-core/tests/fake_claude.py');
const enabled = Boolean(bin && existsSync(bin) && existsSync(fakeClaude));

describe.skipIf(!enabled)('hive5-core binary conformance', () => {
  let base: string;
  let daemon: ChildProcess;
  let hive: HiveApp;
  let databaseUrl: string;
  let pluginsDir: string;
  let user: AuthTokenResponse;
  let restart: () => Promise<void>;
  let socket: string;

  const api = async <T = unknown>(method: string, url: string, payload?: unknown) => {
    const res = await hive.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${user.token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };
  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > until) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const runOf = async (runId: string) => (await api<{ run: AgentRunDetails & { runtime?: string }; events: PersistedRunEvent[]; approvals: AgentApproval[] }>('GET', `/api/agents/runs/${runId}`)).body;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'hcb-'));
    const state = join(base, 'core');
    socket = join(base, 'core.sock');
    const dataDir = join(base, 'data');
    await mkdir(join(dataDir, 'workspaces'), { recursive: true });
    await mkdir(state, { recursive: true });
    await writeFile(join(state, 'config.json'), JSON.stringify({ workspaceRoots: [join(dataDir, 'workspaces')], claudePath: fakeClaude }));
    daemon = spawn(bin!, ['daemon', '--foreground', '--state-dir', state, '--socket', socket], {
      stdio: 'ignore',
      env: { PATH: process.env['PATH'] ?? '', HOME: base, HIVE5_CORE_CLAUDE_PATH: fakeClaude },
    });
    for (let i = 0; i < 100 && !existsSync(socket); i++) await new Promise((r) => setTimeout(r, 50));
    process.env['HIVE_AGENT_RUNTIME'] = 'core';
    process.env['HIVE5_CORE_SOCKET'] = socket;
    // bubblewrap needs unprivileged user namespaces, which CI hosts often forbid
    process.env['HIVE5_CORE_SANDBOX'] = process.env['HIVE5_CORE_TEST_SANDBOX'] ?? 'none';
    pluginsDir = await writeFakePlugins();
    databaseUrl = await createTestDatabase(inject('hiveTemplateDbUrl'));
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
      ALLOW_DEV_LOGIN: '1',
      SESSION_SECRET: 'test-secret-test-secret-test-secret-123',
      HIVE_DATA_DIR: dataDir,
      HIVE_WEB_DIST: 'does-not-exist',
      HIVE_PLUGINS_DIR: pluginsDir,
      HIVE_CATALOG_DIR: join(base, 'catalog'),
      LOG_LEVEL: 'silent',
    });
    restart = async () => {
      await hive.close();
      hive = await buildApp({ config, log: createLogger({ level: 'silent' }), modules: ['agents', 'runners'] });
    };
    hive = await buildApp({ config, log: createLogger({ level: 'silent' }), modules: ['agents', 'runners'] });
    user = (await hive.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'bin@example.com', name: 'Bin', client: 'desktop' } })).json() as AuthTokenResponse;
    fakeState().connected = true;
  });

  afterAll(async () => {
    await hive?.close();
    daemon?.kill('SIGTERM');
    if (databaseUrl) await dropDatabase(databaseUrl);
    delete process.env['HIVE_AGENT_RUNTIME'];
    delete process.env['HIVE5_CORE_SOCKET'];
    delete process.env['HIVE5_CORE_SANDBOX'];
    if (base) await rm(base, { recursive: true, force: true });
    if (pluginsDir) await rm(pluginsDir, { recursive: true, force: true });
  });

  it('runs a server turn through the daemon', async () => {
    expect((await api<{ server: string }>('GET', '/api/agents/runtime')).body.server).toBe('core');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Binarny', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'cześć' })).body.run.id;
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return ['succeeded', 'failed'].includes(r.run.status) ? r : null;
    });
    expect(done.run.error).toBeNull();
    expect(done.run.status).toBe('succeeded');
    expect(done.run.runtime).toBe('core');
    expect(done.run.result).toContain('cześć');
  });

  it('relays an ask-first tool permission', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Pytający', permissions: 'ask_first' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'tool:Bash:ls' })).body.run.id;
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.approvals.length ? r : r.run.finishedAt ? r : null;
    });
    expect(blocked.approvals).toHaveLength(1);
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, { decision: 'approve' })).status).toBe(200);
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.finishedAt ? r : null;
    });
    expect(done.run.status).toBe('succeeded');
  });

  it('survives a hive-server restart in the middle of a turn', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Wytrwały', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'slow:2' })).body.run.id;
    // wait until the session exists in the daemon (a run still being prepared is cancelled by a shutdown)
    await waitFor(async () => {
      const [row] = await hive.db<{ coreSessionId: string | null }[]>`SELECT core_session_id FROM agent_runs WHERE id = ${runId}`;
      return row?.coreSessionId ?? null;
    });
    await restart();
    expect((await runOf(runId)).run.status).toBe('running');
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.finishedAt ? r : null;
    });
    expect(done.run.status).toBe('succeeded');
  });

  it('executes device runs as the device runner (protocol v2, approvals relayed)', async () => {
    await hive.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = hive.app.server.address();
    const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Ten laptop', os: 'linux' })).body;
    const client = await Hive5CoreClient.connect({ socketPath: socket, clientName: 'test', clientVersion: '0' });
    await client.call('runner.configure', { server: url, deviceToken: reg.token, enable: true });
    await waitFor(async () => (await api<{ devices: Device[] }>('GET', '/api/runners/devices')).body.devices.find((d) => d.id === reg.device.id)?.online);
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Lokalny', permissions: 'ask_first', runnerTarget: `device:${reg.device.id}` })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'tool:Bash:ls' })).body.run.id;
    const blocked = await waitFor(async () => {
      const r = await runOf(runId);
      return r.approvals.length ? r : r.run.finishedAt ? r : null;
    });
    expect(blocked.run.error).toBeNull();
    expect(blocked.approvals).toHaveLength(1);
    expect((await api('POST', `/api/agents/approvals/${blocked.approvals[0]!.id}`, { decision: 'approve' })).status).toBe(200);
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.finishedAt ? r : null;
    });
    expect(done.run.error).toBeNull();
    expect(done.run.status).toBe('succeeded');
    await client.call('runner.disable', {});
    await client.close();
  });
});
