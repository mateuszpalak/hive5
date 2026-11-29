import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse } from '@hive/contracts';
import type { SessionStartParams } from '@hive/hive5-core-client';
import { FakeCore } from '@hive/hive5-core-client/fake';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { coreSupportsProvider } from '../runner.ts';

/**
 * PLQ-427: a Codex agent on the server runs in the hive5-core daemon when the daemon announces the
 * `codex` feature — the session gets `provider: codex`, the executor's own CODEX_HOME and the run
 * MCP, and no Claude-only settings.
 */

const REPO = resolve(import.meta.dirname, '../../../../../..');
let t: TestApp;
let member: AuthTokenResponse;
let core: FakeCore;
let base: string;
let pluginsDir: string;
const saved = { bin: process.env['HIVE_CODEX_BIN'], runtime: process.env['HIVE_AGENT_RUNTIME'], socket: process.env['HIVE5_CORE_SOCKET'] };

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'hcx-'));
  core = new FakeCore({ extraFeatures: ['codex'] });
  await core.listen(join(base, 'core.sock'));
  await mkdir(join(REPO, 'data'), { recursive: true });
  pluginsDir = await mkdtemp(join(REPO, 'data', 'test-plugins-'));
  const fakeClaude = await writeFakePlugins();
  await cp(fakeClaude, pluginsDir, { recursive: true });
  await rm(fakeClaude, { recursive: true, force: true });
  await cp(join(REPO, 'plugins/codex/1.1.0'), join(pluginsDir, 'codex', '1.1.0'), { recursive: true });
  process.env['HIVE_CODEX_BIN'] = join(REPO, 'plugins/codex/test/fake-codex.mjs');
  process.env['HIVE_AGENT_RUNTIME'] = 'core';
  process.env['HIVE5_CORE_SOCKET'] = join(base, 'core.sock');
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: await mkdtemp(join(tmpdir(), 'hcx-cat-')) } });
  member = await t.login('ala@example.com', 'Ala');
});

afterAll(async () => {
  await t?.close();
  await core?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(base, { recursive: true, force: true });
  for (const [k, v] of [
    ['HIVE_CODEX_BIN', saved.bin],
    ['HIVE_AGENT_RUNTIME', saved.runtime],
    ['HIVE5_CORE_SOCKET', saved.socket],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Codex in hive5-core (PLQ-427)', () => {
  it('routes by the daemon features', () => {
    expect(coreSupportsProvider(['agent'], 'claude')).toBe(true);
    expect(coreSupportsProvider(['agent'], 'codex')).toBe(false);
    expect(coreSupportsProvider(['agent', 'codex'], 'codex')).toBe(true);
  });

  it('starts a Codex session with the executor CODEX_HOME and no Claude settings', async () => {
    const home = join(t.config.dataDir, 'users', member.user.id, 'codex');
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'fake-env.json'), JSON.stringify({ FAKE_CODEX_SCENARIO: 'text' }));
    const agent = (
      await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(member.token), payload: { name: 'Kodeks', provider: 'codex', model: 'default', permissions: 'ask_first' } })
    ).json() as { agent: AgentDetails };
    const started = (await t.app.inject({ method: 'POST', url: `/api/agents/${agent.agent.id}/runs`, headers: t.bearer(member.token), payload: { prompt: 'Cześć' } })).json() as {
      run: AgentRunDetails;
    };
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ status: string; result: string | null }> } }).getHandle(started.run.id);
    expect(await handle.done).toMatchObject({ status: 'succeeded', result: 'Echo: Cześć' });
    const start = core.calls.filter((c) => c.method === 'session.start').map((c) => c.params as SessionStartParams & { kind: 'agent' })[0]!;
    expect(start.agent).toMatchObject({ provider: 'codex', codexHome: home, model: 'default', permissionMode: 'ask_first' });
    expect(start.agent).not.toHaveProperty('claudeConfigDir');
    expect(Object.keys(start.agent.mcpServers ?? {})).toEqual(['hive']);
  });
});
