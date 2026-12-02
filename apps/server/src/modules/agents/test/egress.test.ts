import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import WebSocket from 'ws';
import { CORE_CAPABILITIES, EGRESS_DEFAULT_ALLOWLIST, type AuthTokenResponse, type EgressSettingsResponse, type RegisterDeviceResponse, type RunnerServerMessage } from '@hive/contracts';
import type { SessionStartParams } from '@hive/hive5-core-client';
import { FakeCore } from '@hive/hive5-core-client/fake';
import { buildApp, type HiveApp } from '../../../app.ts';
import { loadConfig } from '../../../core/config.ts';
import { createLogger } from '../../../core/logger.ts';
import { createTestDatabase, dropDatabase } from '../../../../test/test-db.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';

/**
 * PLQ-555 (D53): the egress allowlist of agent runs: the settings routes (admins write, members
 * read, strict validation), the project override, and what runs get: `isolation.network` for
 * hive5-core sessions (FakeCore), `RunnerJob.network` for devices, and a refusal wherever the
 * restriction cannot be enforced (an older daemon or device, the in-process runtime).
 *
 * PLQ-560: on by default (`restrictedBy: 'default'` for an org that never saved its settings),
 * with the run's MCP origin pinned (`mcpOrigins`); the default falls back to the direct network
 * (with a transcript line) where the executor cannot enforce it, an explicit restriction never does.
 */

/** `isolation.network` of a server run: the allowlist plus the pinned local MCP origin */
const serverNet = (allow: string[], includeDefaults = true) => ({ mode: 'proxy', includeDefaults, allow, mcpOrigins: [expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/)] });
const said = (events: PersistedRunEvent[], text: string) => events.some((e) => e.type === 'thinking' && JSON.stringify(e).includes(text));

type Api = <T = unknown>(method: string, url: string, token: string, payload?: unknown) => Promise<{ status: number; body: T }>;
const apiFor =
  (inject: HiveApp['app']['inject']): Api =>
  async (method, url, token, payload) => {
    const res = await inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as never };
  };

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

let pluginsDir: string;
let catalogDir: string;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-egress-catalog-'));
  fakeState().connected = true;
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

/** A server whose runs execute in a FakeCore daemon. */
async function coreServer(contractRevision?: number | null, capabilities?: readonly string[]) {
  const base = await mkdtemp(join(tmpdir(), 'hc-egress-'));
  const socketPath = join(base, 'core.sock');
  const core = new FakeCore({
    ...(contractRevision !== undefined ? { contractRevision } : {}),
    ...(capabilities ? { capabilities } : {}),
    agentScript: async (t) => ({ result: `Echo: ${t.input}` }),
  });
  await core.listen(socketPath);
  const databaseUrl = await createTestDatabase(inject('hiveTemplateDbUrl'));
  const config = loadConfig({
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
    HIVE5_CORE_SOCKET: socketPath,
  });
  const hive = await buildApp({ config, log: createLogger({ level: process.env['TEST_LOG_LEVEL'] ?? 'silent' }), modules: ['agents'] });
  const login = async (email: string, name: string) => (await hive.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email, name, client: 'desktop' } })).json() as AuthTokenResponse;
  return {
    hive,
    core,
    api: apiFor(hive.app.inject.bind(hive.app)),
    login,
    starts: () => core.calls.filter((c) => c.method === 'session.start').map((c) => c.params as SessionStartParams & { kind: 'agent' }),
    async close() {
      await hive.close();
      await core.close();
      await dropDatabase(databaseUrl);
      await rm(base, { recursive: true, force: true });
    },
  };
}

describe('egress settings and server runs (hive5-core)', () => {
  let s: Awaited<ReturnType<typeof coreServer>>;
  let owner: AuthTokenResponse;
  let member: AuthTokenResponse;
  let projectId: string;
  let otherProjectId: string;

  beforeAll(async () => {
    s = await coreServer();
    owner = await s.login('owner@example.com', 'Owner');
    member = await s.login('member@example.com', 'Member');
    projectId = (await s.api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Shop' })).body.project.id;
    otherProjectId = (await s.api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Docs' })).body.project.id;
  });
  afterAll(async () => {
    await s?.close();
  });

  const run = async (body: Record<string, unknown>) => {
    const agent = (await s.api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Net', permissions: 'ask_first' })).body.agent;
    const runId = (await s.api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Go', ...body })).body.run.id;
    const done = await waitFor(async () => {
      const r = (await s.api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, owner.token)).body;
      return r.run.finishedAt ? r : null;
    });
    return { ...done, start: s.starts().find((p) => p.labels?.['hive.runId'] === runId) ?? null };
  };

  it('starts with the defaults: enforced (PLQ-560), the default list shown, members read, admins write', async () => {
    const got = await s.api<EgressSettingsResponse>('GET', '/api/agents/egress', member.token);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ org: { enforced: true, includeDefaults: true, allow: [] }, updatedAt: null, projects: [], canManage: false });
    expect(got.body.defaults.flatMap((g) => g.domains)).toEqual([...EGRESS_DEFAULT_ALLOWLIST]);
    expect((await s.api<EgressSettingsResponse>('GET', '/api/agents/egress', owner.token)).body.canManage).toBe(true);
    expect((await s.api('PUT', '/api/agents/egress', member.token, { enforced: true, includeDefaults: true, allow: [] })).status).toBe(403);
    expect((await s.api('PUT', `/api/agents/egress/projects/${projectId}`, member.token, { enforce: true, add: [], remove: [] })).status).toBe(403);
  });

  it('a run of an org that never saved its settings is restricted by default, with the MCP origin pinned', async () => {
    const r = await run({});
    expect(r.run.status).toBe('succeeded');
    expect(r.start?.isolation?.network).toEqual(serverNet([]));
    // the pinned origin is exactly the origin of the session's Hive5 MCP server
    const mcpUrl = (r.start?.agent?.mcpServers?.['hive'] as { url: string }).url;
    expect((r.start?.isolation?.network as { mcpOrigins: string[] }).mcpOrigins).toEqual([new URL(mcpUrl).origin]);
    expect(said(r.events, 'Network: only the allowlist (the default list;')).toBe(true);
  });

  it('refuses invalid entries and foreign projects', async () => {
    for (const bad of ['10.0.0.1', '*', '*.com', 'localhost', 'https://x.example', 'x.example:443', 'a_b.example']) {
      const res = await s.api<{ error: { message: string } }>('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: [bad] });
      expect(res.status, bad).toBe(400);
    }
    expect((await s.api('PUT', '/api/agents/egress', owner.token, { enforced: true })).status).toBe(400);
    expect((await s.api('PUT', `/api/agents/egress/projects/${crypto.randomUUID()}`, owner.token, { enforce: false, add: [], remove: [] })).status).toBe(404);
    expect((await s.api('PUT', '/api/agents/egress/projects/not-a-uuid', owner.token, { enforce: false, add: [], remove: [] })).status).toBe(400);
    expect((await s.api('PUT', `/api/agents/egress/projects/${projectId}`, owner.token, { enforce: false, add: ['a.example'], remove: ['A.example'] })).status).toBe(400);
    expect((await s.api('DELETE', `/api/agents/egress/projects/${projectId}`, owner.token)).status).toBe(404);
  });

  it('an enforced org list reaches the session as the proxy policy, narrowed and extended per project', async () => {
    const saved = await s.api<{ org: unknown }>('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: ['Registry.Corp.example', 'registry.corp.example'] });
    expect(saved.status).toBe(200);
    expect(saved.body.org).toEqual({ enforced: true, includeDefaults: true, allow: ['registry.corp.example'] });

    const plain = await run({});
    expect(plain.run.status).toBe('succeeded');
    expect(plain.start?.isolation?.network).toEqual(serverNet(['registry.corp.example']));
    expect(said(plain.events, 'Network: only the allowlist')).toBe(true);

    const put = await s.api<{ project: { projectName: string } }>('PUT', `/api/agents/egress/projects/${projectId}`, owner.token, {
      enforce: false,
      add: ['api.partner.example'],
      remove: ['registry.corp.example'],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.project.projectName).toBe('Shop');
    const narrowed = await run({ projectId });
    expect(narrowed.start?.isolation?.network).toEqual(serverNet(['api.partner.example']));

    // removing a default entry sends the full list without the daemon defaults
    await s.api('PUT', `/api/agents/egress/projects/${projectId}`, owner.token, { enforce: false, add: [], remove: ['*.github.com'] });
    const noDefaults = await run({ projectId });
    const net = noDefaults.start?.isolation?.network as { includeDefaults: boolean; allow: string[] };
    expect(net.includeDefaults).toBe(false);
    expect(net.allow).toContain('github.com');
    expect(net.allow).toContain('registry.corp.example');
    expect(net.allow).not.toContain('*.github.com');

    // another project keeps the org list; the listing shows the override
    expect((await run({ projectId: otherProjectId })).start?.isolation?.network).toEqual(serverNet(['registry.corp.example']));
    const listing = (await s.api<EgressSettingsResponse>('GET', '/api/agents/egress', member.token)).body;
    expect(listing.projects).toEqual([expect.objectContaining({ projectId, projectName: 'Shop', policy: { enforce: false, add: [], remove: ['*.github.com'] } })]);
    expect(listing.updatedAt).not.toBeNull();
  });

  it('a project can switch the restriction on while the org has it off', async () => {
    await s.api('PUT', '/api/agents/egress', owner.token, { enforced: false, includeDefaults: true, allow: [] });
    await s.api('PUT', `/api/agents/egress/projects/${projectId}`, owner.token, { enforce: true, add: ['only.example'], remove: [] });
    expect((await run({ projectId })).start?.isolation?.network).toEqual(serverNet(['only.example']));
    expect((await run({ projectId: otherProjectId })).start?.isolation?.network).toBe(true);
    expect((await s.api('DELETE', `/api/agents/egress/projects/${projectId}`, owner.token)).status).toBe(200);
    expect((await run({ projectId })).start?.isolation?.network).toBe(true);
  });
});

describe('a daemon that cannot enforce the allowlist', () => {
  const runIn = async (s: Awaited<ReturnType<typeof coreServer>>, token: string) => {
    const agent = (await s.api<{ agent: AgentDetails }>('POST', '/api/agents', token, { name: 'Old', permissions: 'ask_first' })).body.agent;
    const runId = (await s.api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, token, { prompt: 'Go' })).body.run.id;
    const r = await waitFor(async () => {
      const got = (await s.api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, token)).body;
      return got.run.finishedAt ? got : null;
    });
    return { ...r, start: s.starts().find((p) => p.labels?.['hive.runId'] === runId) ?? null };
  };

  it('without egress-proxy: the default falls back to the direct network and says so; an explicit restriction refuses the run', async () => {
    const s = await coreServer(null);
    try {
      const owner = await s.login('owner@example.com', 'Owner');
      const byDefault = await runIn(s, owner.token);
      expect(byDefault.run.status).toBe('succeeded');
      expect(byDefault.start?.isolation?.network).toBe(true);
      expect(said(byDefault.events, 'Network: not restricted.')).toBe(true);
      expect(said(byDefault.events, 'Hive5 Core on the server is too old')).toBe(true);

      await s.api('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: [] });
      const before = s.starts().length;
      const r = await runIn(s, owner.token);
      expect(r.run.status).toBe('failed');
      expect(r.run.error).toMatch(/Hive5 Core on the server is too old/);
      expect(s.starts()).toHaveLength(before);
    } finally {
      await s.close();
    }
  });

  it('with egress-proxy but without egress-mcp: the default falls back; an explicit restriction runs as in PLQ-555 (no mcpOrigins)', async () => {
    const s = await coreServer(
      undefined,
      CORE_CAPABILITIES.filter((c) => c !== 'egress-mcp'),
    );
    try {
      const owner = await s.login('owner@example.com', 'Owner');
      const byDefault = await runIn(s, owner.token);
      expect(byDefault.run.status).toBe('succeeded');
      expect(byDefault.start?.isolation?.network).toBe(true);
      expect(said(byDefault.events, 'keep Hive5 tools reachable')).toBe(true);

      await s.api('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: ['registry.corp.example'] });
      const r = await runIn(s, owner.token);
      expect(r.run.status).toBe('succeeded');
      // the MCP origin is 127.0.0.1: not a domain, so nothing joins the allowlist
      expect(r.start?.isolation?.network).toEqual({ mode: 'proxy', includeDefaults: true, allow: ['registry.corp.example'] });
    } finally {
      await s.close();
    }
  });
});

/** A minimal device runner speaking the /ws/runner protocol v2. */
class FakeDevice {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(base: string, token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.1.0-test', os: 'linux', protocol: 2, features, activeRuns: [], maxConcurrentRuns: 2 }));
    await waitFor(async () => this.messages.some((m) => m.t === 'hello'));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

describe('device runs and the in-process runtime', () => {
  let t: TestApp;
  let base: string;
  let owner: AuthTokenResponse;
  const api: Api = (...args) => apiFor(t.app.inject.bind(t.app))(...args);

  beforeAll(async () => {
    t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir, HIVE_BASE_URL: 'https://hive.example' } });
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = t.app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    owner = await t.login('ola@example.com', 'Ola');
    await api('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: ['registry.corp.example'] });
  });
  afterAll(async () => {
    await t?.close();
  });

  const runOn = async (features: string[]) => {
    const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Dev ${features.length}`, os: 'linux' })).body;
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Local', runnerTarget: `device:${reg.device.id}`, permissions: 'ask_first' })).body.agent;
    const device = new FakeDevice();
    await device.connect(base, reg.token, features);
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Fix' })).body.run.id;
    return { device, runId };
  };

  const runStart = (device: FakeDevice) => waitFor(async () => device.messages.find((m): m is Extract<RunnerServerMessage, { t: 'run.start' }> => m.t === 'run.start'));

  it('sends the allowlist with the pinned MCP origin to a device with feature egress_mcp (PLQ-560)', async () => {
    const { device, runId } = await runOn(['seq', 'resume', 'approvals', 'mcp', 'repo_paths', 'egress_proxy', 'egress_mcp']);
    const start = await runStart(device);
    expect(start.job.runId).toBe(runId);
    expect(start.job.network).toEqual({ mode: 'proxy', includeDefaults: true, allow: ['registry.corp.example'], mcpOrigins: ['https://hive.example'] });
    expect(start.job.mcp?.url).toBe('https://hive.example/mcp/run');
    await device.close();
  });

  it('sends the allowlist (with the server MCP host) to a device with feature egress_proxy only', async () => {
    const { device, runId } = await runOn(['seq', 'resume', 'approvals', 'mcp', 'repo_paths', 'egress_proxy']);
    const start = await runStart(device);
    expect(start.job.runId).toBe(runId);
    expect(start.job.network).toEqual({ mode: 'proxy', includeDefaults: true, allow: ['registry.corp.example', 'hive.example'] });
    expect(start.job.mcp?.url).toBe('https://hive.example/mcp/run');
    await device.close();
  });

  it('refuses to send a restricted run to an older device', async () => {
    const { device, runId } = await runOn(['seq', 'resume', 'approvals', 'mcp', 'repo_paths']);
    const r = await waitFor(async () => {
      const got = (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body;
      return got.run.finishedAt ? got : null;
    });
    expect(r.run.status).toBe('failed');
    expect(r.run.error).toMatch(/older Hive5 Core version that cannot enforce it/);
    expect(device.messages.some((m) => m.t === 'run.start')).toBe(false);
    await device.close();
  });

  it('the default restriction falls back to the direct network on an older device and the in-process runtime, and says so', async () => {
    await t.db`DELETE FROM agent_egress_settings`;
    try {
      const { device, runId } = await runOn(['seq', 'resume', 'approvals', 'mcp', 'repo_paths', 'egress_proxy']);
      const start = await runStart(device);
      expect(start.job.runId).toBe(runId);
      expect(start.job.network ?? null).toBeNull();
      await device.close();
      const events = (await api<{ events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.events;
      expect(said(events, 'the Hive5 app on the device is too old')).toBe(true);

      const fresh = await runOn(['seq', 'resume', 'approvals', 'mcp', 'repo_paths', 'egress_proxy', 'egress_mcp']);
      expect((await runStart(fresh.device)).job.network).toEqual({ mode: 'proxy', includeDefaults: true, allow: [], mcpOrigins: ['https://hive.example'] });
      await fresh.device.close();

      const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Sdk default', permissions: 'ask_first' })).body.agent;
      const sdkRun = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Go' })).body.run.id;
      const r = await waitFor(async () => {
        const got = (await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${sdkRun}`, owner.token)).body;
        return got.run.finishedAt ? got : null;
      });
      expect(r.run.status).toBe('succeeded');
      expect(said(r.events, 'this run uses the built-in runtime')).toBe(true);
    } finally {
      await api('PUT', '/api/agents/egress', owner.token, { enforced: true, includeDefaults: true, allow: ['registry.corp.example'] });
    }
  });

  it('refuses a restricted server run on the in-process runtime', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Sdk', permissions: 'ask_first' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Go' })).body.run.id;
    const r = await waitFor(async () => {
      const got = (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body;
      return got.run.finishedAt ? got : null;
    });
    expect(r.run.status).toBe('failed');
    expect(r.run.error).toMatch(/only Hive5 Core can enforce/);
  });
});
