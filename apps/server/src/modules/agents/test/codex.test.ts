import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalRisk, type AuthTokenResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent, ProviderInfo } from '../types.ts';

/**
 * PLQ-427 end to end on the server (SDK runtime): the real plugins/codex/1.1.0 driving a scripted
 * fake `codex app-server` (plugins/codex/test/fake-codex.mjs). Proves: account status, a Codex
 * agent next to Claude, a command approval through the Hive5 approval card (never auto-approved),
 * the reply and the usage accounting.
 */

const REPO = resolve(import.meta.dirname, '../../../../../..');
const FAKE = join(REPO, 'plugins/codex/test/fake-codex.mjs');

let t: TestApp;
let member: AuthTokenResponse;
let pluginsDir: string;
const savedBin = process.env['HIVE_CODEX_BIN'];

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

/** the fake reads its scenario from the user's CODEX_HOME (the plugin gives Codex a clean env) */
async function fakeScenario(userId: string, scenario: string): Promise<void> {
  const home = join(t.config.dataDir, 'users', userId, 'codex');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'fake-env.json'), JSON.stringify({ FAKE_CODEX_SCENARIO: scenario }));
}

beforeAll(async () => {
  // inside the checkout (git-ignored data/): the copied plugin resolves @hive/* and zod from node_modules
  await mkdir(join(REPO, 'data'), { recursive: true });
  pluginsDir = await mkdtemp(join(REPO, 'data', 'test-plugins-'));
  const fakeClaude = await writeFakePlugins();
  await cp(fakeClaude, pluginsDir, { recursive: true });
  await rm(fakeClaude, { recursive: true, force: true });
  await cp(join(REPO, 'plugins/codex/1.1.0'), join(pluginsDir, 'codex', '1.1.0'), { recursive: true });
  process.env['HIVE_CODEX_BIN'] = FAKE;
  const catalogDir = await mkdtemp(join(tmpdir(), 'hive-codex-catalog-'));
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  member = await t.login('ala@example.com', 'Ala');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  if (savedBin === undefined) delete process.env['HIVE_CODEX_BIN'];
  else process.env['HIVE_CODEX_BIN'] = savedBin;
});

describe('Codex provider (PLQ-427)', () => {
  it('lists Codex next to Claude with its models and the account Codex uses', async () => {
    const list = await api<{ providers: ProviderInfo[] }>('GET', '/api/agents/providers', member.token);
    expect(list.body.providers.map((p) => [p.id, p.status, p.available])).toEqual([
      ['claude', 'stable', true],
      ['codex', 'experimental', true],
    ]);
    expect(list.body.providers[1]!.models[0]).toEqual({ id: 'default', label: 'Domyślny model Codex (zalecany)' });
    await fakeScenario(member.user.id, 'text');
    const status = await api<{ status: { connected: boolean; account?: { plan?: string } } }>('GET', '/api/agents/providers/codex/status', member.token);
    expect(status.body.status).toMatchObject({ connected: true, account: { plan: 'ChatGPT Plus' } });
  });

  it('runs a Codex agent: the command waits for the person on an approval card, then the reply and usage land', async () => {
    await fakeScenario(member.user.id, 'approval');
    const created = await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Kodeks', provider: 'codex', model: 'default', permissions: 'ask_first' });
    expect(created.status).toBe(201);
    const agent = created.body.agent;
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Posprzątaj build' });
    expect(started.status).toBe(201);
    const runId = started.body.run.id;

    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    await t.bus.idle();
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, member.token)).body.agent.status).toBe('blocked');
    const pending = await api<{ approvals: AgentApproval[] }>('GET', '/api/agents/approvals', member.token);
    const card = pending.body.approvals.find((a) => a.id === requested.approval.id)!;
    expect(card).toMatchObject({ kind: 'tool', tool: 'Bash', title: 'Uruchomienie polecenia: rm -rf build' });
    // the risk chips apply to Codex commands unchanged (rm -rf → irreversible)
    expect(approvalRisk({ kind: 'tool', tool: card.tool, input: card.input }).traits).toContain('irreversible');

    expect((await api('POST', `/api/agents/approvals/${card.id}`, member.token, { decision: 'approve' })).status).toBe(200);
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ status: string; result: string | null }> } }).getHandle(runId);
    expect(await handle.done).toMatchObject({ status: 'succeeded', result: 'Zrobione.' });
    await t.bus.idle();

    const detail = await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, member.token);
    expect(detail.body.run).toMatchObject({ status: 'succeeded', usage: { inputTokens: 100, outputTokens: 10 } });
    const types = detail.body.events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['tool_use', 'approval_request', 'tool_result', 'message', 'usage', 'done']));
    expect(types.indexOf('approval_request')).toBeLessThan(types.indexOf('tool_result'));
    const [usage] = await t.db<{ provider: string; inputTokens: number }[]>`SELECT provider, input_tokens FROM agent_turn_usage WHERE run_id = ${runId}`;
    expect({ provider: usage?.provider, inputTokens: Number(usage?.inputTokens) }).toEqual({ provider: 'codex', inputTokens: 100 });
  });

  it('a rejected approval declines the command (the agent goes on without it)', async () => {
    await fakeScenario(member.user.id, 'approval');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Kodeks 2', provider: 'codex', model: 'default', permissions: 'ask_first' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'x' })).body.run.id;
    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'reject', comment: 'Nie usuwaj' });
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('Nie dostałem zgody.');
  });

  it('PLQ-434: a full-access Codex run still stops on a stop rule (rm -rf) and waits for the person', async () => {
    await fakeScenario(member.user.id, 'approval');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Kodeks pełny', provider: 'codex', model: 'default', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Posprzątaj' })).body.run.id;
    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    expect(requested.approval).toMatchObject({ tool: 'Bash', stopRule: { id: 'rm_recursive', builtin: true } });
    const opts = await api<{ options: { eligible: boolean } }>('GET', `/api/agents/approvals/${requested.approval.id}/rule-options`, member.token);
    expect(opts.body.options.eligible).toBe(false);
    await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'reject' });
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('Nie dostałem zgody.');
  });

  it('PLQ-434: a full-access Codex run gets everything else allowed by the server without a card', async () => {
    const home = join(t.config.dataDir, 'users', member.user.id, 'codex');
    await writeFile(join(home, 'fake-env.json'), JSON.stringify({ FAKE_CODEX_SCENARIO: 'approval', FAKE_CODEX_COMMAND: 'npm test' }));
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Kodeks pełny 2', provider: 'codex', model: 'default', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Uruchom testy' })).body.run.id;
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('Zrobione.');
    const rows = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_approvals WHERE run_id = ${runId}`;
    expect(rows[0]!.n).toBe(0);
  });
});
