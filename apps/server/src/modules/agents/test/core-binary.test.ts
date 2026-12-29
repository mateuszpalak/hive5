import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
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

const bin = process.env['HIVE5_CORE_BIN'];
const fakeClaude = join(REPO_ROOT, 'crates/hive5-core/tests/fake_claude.py');
const enabled = Boolean(bin && existsSync(bin) && existsSync(fakeClaude));

async function stopAndWait(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const forceKill = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(forceKill);
}

describe.skipIf(!enabled)('hive5-core binary conformance', () => {
  let base: string;
  let daemon: ChildProcess;
  let hive: HiveApp;
  let databaseUrl: string;
  let pluginsDir: string;
  let user: AuthTokenResponse;
  let restart: () => Promise<void>;
  let port = 0;
  let deviceTarget: string;
  let client: Hive5CoreClient;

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
  const deviceOnline = () => waitFor(async () => (await api<{ devices: Device[] }>('GET', '/api/runners/devices')).body.devices.find((d) => `device:${d.id}` === deviceTarget)?.online);
  const runOf = async (runId: string) => (await api<{ run: AgentRunDetails & { runtime?: string }; events: PersistedRunEvent[]; approvals: AgentApproval[] }>('GET', `/api/agents/runs/${runId}`)).body;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'hcb-'));
    const state = join(base, 'core');
    const socket = join(base, 'core.sock');
    const dataDir = join(base, 'data');
    await mkdir(join(dataDir, 'workspaces'), { recursive: true });
    await mkdir(state, { recursive: true });
    await writeFile(join(state, 'config.json'), JSON.stringify({ workspaceRoots: [join(dataDir, 'workspaces')], claudePath: fakeClaude, isolation: { required: false } }));
    daemon = spawn(bin!, ['daemon', '--foreground', '--state-dir', state, '--socket', socket], {
      stdio: 'ignore',
      env: { PATH: process.env['PATH'] ?? '', HOME: base, HIVE5_CORE_CLAUDE_PATH: fakeClaude },
    });
    for (let i = 0; i < 100 && !existsSync(socket); i++) await new Promise((r) => setTimeout(r, 50));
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
      await hive.app.listen({ host: '127.0.0.1', port });
    };
    hive = await buildApp({ config, log: createLogger({ level: 'silent' }), modules: ['agents', 'runners'] });
    user = (await hive.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'bin@example.com', name: 'Bin', client: 'desktop' } })).json() as AuthTokenResponse;
    fakeState().connected = true;
    await hive.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = hive.app.server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: 'Test laptop', os: 'linux' })).body;
    deviceTarget = `device:${reg.device.id}`;
    client = await Hive5CoreClient.connect({ socketPath: socket, clientName: 'test', clientVersion: '0' });
    await client.call('runner.configure', { server: `http://127.0.0.1:${port}`, deviceToken: reg.token, enable: true });
    await deviceOnline();
  });

  afterAll(async () => {
    await client?.call('runner.disable', {}).catch(() => {});
    await client?.close();
    await hive?.close();
    if (daemon) await stopAndWait(daemon);
    if (databaseUrl) await dropDatabase(databaseUrl);
    if (base) await rm(base, { recursive: true, force: true });
    if (pluginsDir) await rm(pluginsDir, { recursive: true, force: true });
  });

  it('runs a turn on the device', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Binary', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'hi' })).body.run.id;
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return ['succeeded', 'failed'].includes(r.run.status) ? r : null;
    });
    expect(done.run.error).toBeNull();
    expect(done.run.status).toBe('succeeded');
    expect(done.run.runtime).toBe('device');
    expect(done.run.runner).toBe(deviceTarget);
    expect(done.run.result).toContain('hi');
  });

  it('executes runs as the device runner (protocol v2, approvals relayed)', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Asking', permissions: 'ask_first' })).body.agent;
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
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Persistent', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'slow:4' })).body.run.id;
    await waitFor(async () => {
      return (await runOf(runId)).run.status === 'running';
    });
    await restart();
    await deviceOnline();
    const done = await waitFor(async () => {
      const r = await runOf(runId);
      return r.run.finishedAt ? r : null;
    });
    expect(done.run.status).toBe('succeeded');
  });
});
