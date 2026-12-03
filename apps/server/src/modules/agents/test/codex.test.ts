import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalRisk, type AgentsService, type AuthTokenResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import * as repo from '../repo.ts';
import type { ProvidersServiceImpl } from '../providers.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent, ProviderInfo } from '../types.ts';

/**
 * PLQ-427 end to end on the server (SDK runtime): the real plugins/codex/1.2.0 driving a scripted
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
  await cp(join(REPO, 'plugins/codex/1.2.0'), join(pluginsDir, 'codex', '1.2.0'), { recursive: true });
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
    expect(list.body.providers[1]!.models[0]).toEqual({ id: 'default', label: 'Default Codex model (recommended)' });
    await fakeScenario(member.user.id, 'text');
    // the server login the transitional server runtime uses (PLQ-576: `status` answers from devices)
    const status = await (t.services.get('providers') as unknown as ProvidersServiceImpl).serverStatus(member.user.id, 'codex');
    expect(status).toMatchObject({ connected: true, account: { plan: 'ChatGPT Plus' } });
  });

  it('runs a Codex agent: the command waits for the person on an approval card, then the reply and usage land', async () => {
    await fakeScenario(member.user.id, 'approval');
    const created = await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Codex', provider: 'codex', model: 'default', permissions: 'ask_first' });
    expect(created.status).toBe(201);
    const agent = created.body.agent;
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Clean up the build' });
    expect(started.status).toBe(201);
    const runId = started.body.run.id;

    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    await t.bus.idle();
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, member.token)).body.agent.status).toBe('blocked');
    const pending = await api<{ approvals: AgentApproval[] }>('GET', '/api/agents/approvals', member.token);
    const card = pending.body.approvals.find((a) => a.id === requested.approval.id)!;
    expect(card).toMatchObject({ kind: 'tool', tool: 'Bash', title: 'Run command: rm -rf build' });
    // the risk chips apply to Codex commands unchanged (rm -rf → irreversible)
    expect(approvalRisk({ kind: 'tool', tool: card.tool, input: card.input }).traits).toContain('irreversible');

    expect((await api('POST', `/api/agents/approvals/${card.id}`, member.token, { decision: 'approve' })).status).toBe(200);
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ status: string; result: string | null }> } }).getHandle(runId);
    expect(await handle.done).toMatchObject({ status: 'succeeded', result: 'Done.' });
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
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Codex 2', provider: 'codex', model: 'default', permissions: 'ask_first' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'x' })).body.run.id;
    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'reject', comment: 'Do not delete' });
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('I did not get permission.');
  });

  it('PLQ-434: a full-access Codex run still stops on a stop rule (rm -rf) and waits for the person', async () => {
    await fakeScenario(member.user.id, 'approval');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Codex full', provider: 'codex', model: 'default', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Clean up' })).body.run.id;
    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === runId);
    expect(requested.approval).toMatchObject({ tool: 'Bash', stopRule: { id: 'rm_recursive', builtin: true } });
    const opts = await api<{ options: { eligible: boolean } }>('GET', `/api/agents/approvals/${requested.approval.id}/rule-options`, member.token);
    expect(opts.body.options.eligible).toBe(false);
    await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'reject' });
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('I did not get permission.');
  });

  it('PLQ-434: a full-access Codex run gets everything else allowed by the server without a card', async () => {
    const home = join(t.config.dataDir, 'users', member.user.id, 'codex');
    await writeFile(join(home, 'fake-env.json'), JSON.stringify({ FAKE_CODEX_SCENARIO: 'approval', FAKE_CODEX_COMMAND: 'npm test' }));
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Codex full 2', provider: 'codex', model: 'default', permissions: 'full' })).body.agent;
    const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'Run the tests' })).body.run.id;
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string | null }> } }).getHandle(runId);
    expect((await handle.done).result).toBe('Done.');
    const rows = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_approvals WHERE run_id = ${runId}`;
    expect(rows[0]!.n).toBe(0);
  });

  it('PLQ-539: a Claude agent runs one run on Codex; the run, its usage and its handle name the provider', async () => {
    await fakeScenario(member.user.id, 'text');
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Reviewer 539', provider: 'claude', model: 'sonnet', permissions: 'read_only' })).body.agent;
    const agents = t.services.agents as unknown as AgentsService;
    const handle = await agents.runAgent(agent.id, { prompt: 'Review this', actingUserId: member.user.id, provider: 'codex' });
    expect(handle).toMatchObject({ provider: 'codex', model: 'default' });
    // the reply comes from the fake `codex app-server`, not from the Claude plugin
    expect(await handle.done).toMatchObject({ status: 'succeeded', result: expect.stringContaining('Codex says:') });
    await t.bus.idle();
    const [row] = await t.db<{ provider: string; model: string | null }[]>`SELECT provider, model FROM agent_runs WHERE id = ${handle.runId}`;
    expect(row).toEqual({ provider: 'codex', model: 'default' });
    const [usage] = await t.db<{ provider: string }[]>`SELECT provider FROM agent_turn_usage WHERE run_id = ${handle.runId}`;
    expect(usage?.provider).toBe('codex');
    // the agent's own settings are untouched
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, member.token)).body.agent).toMatchObject({ provider: 'claude', model: 'sonnet' });
  });

  it("PLQ-539: a run override is checked against the provider's models", async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Reviewer 539b', provider: 'claude', model: 'sonnet' })).body.agent;
    const agents = t.services.agents as unknown as AgentsService;
    await expect(agents.runAgent(agent.id, { prompt: 'x', actingUserId: member.user.id, provider: 'codex', model: 'opus' })).rejects.toMatchObject({ status: 400 });
    await expect(agents.runAgent(agent.id, { prompt: 'x', actingUserId: member.user.id, provider: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(agents.runAgent(agent.id, { prompt: 'x', actingUserId: member.user.id, model: 'gpt-6.2-sol' })).rejects.toMatchObject({ status: 400 });
    const [n] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs WHERE agent_id = ${agent.id}`;
    expect(n!.n).toBe(0);
  });

  it('PLQ-539: a conversation resumes only a session of the same provider', async () => {
    const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name: 'Resume 539', provider: 'claude', model: 'sonnet' })).body.agent;
    const insert = async (provider: string, session: string, at: string) => {
      const [r] = await t.db<{ id: string }[]>`
        INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, context, provider, model, status, provider_session_id, started_at)
        VALUES (${agent.id}, ${agent.orgId}, ${member.user.id}, 'x', ${t.db.json({ conversationKey: 'k539' })}, ${provider}, null, 'succeeded', ${session}, ${at})
        RETURNING id`;
      return r!.id;
    };
    const claudeRun = await insert('claude', 'claude-session', '2026-12-01T10:00:00Z');
    const codexRun = await insert('codex', 'codex-thread', '2026-12-01T11:00:00Z');
    expect(await repo.findConversationSession(t.db, agent.id, member.user.id, 'k539', 'claude')).toBe('claude-session');
    expect(await repo.findConversationSession(t.db, agent.id, member.user.id, 'k539', 'codex')).toBe('codex-thread');
    expect(await repo.findRunSession(t.db, claudeRun, { agentId: agent.id, executorId: member.user.id, provider: 'codex' })).toBeNull();
    expect(await repo.findRunSession(t.db, codexRun, { agentId: agent.id, executorId: member.user.id, provider: 'codex' })).toBe('codex-thread');
  });

  describe('PLQ-540 (D52): reviewer models', () => {
    const limitsAt = (provider: string, usedPercent: number) => ({
      provider,
      windows: [{ id: 'five_hour', label: 'Session (5 hours)', usedPercent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
    const setLimits = (provider: string, usedPercent: number) => t.services.get('providers').recordLimits(member.user.id, provider, limitsAt(provider, usedPercent));
    const runRow = async (runId: string) =>
      (
        await t.db<{ provider: string; model: string | null; context: { reviewer?: { reason: string; skipped: unknown[] } } }[]>`SELECT provider, model, context FROM agent_runs WHERE id = ${runId}`
      )[0]!;
    const reviewerAgent = async (name: string, reviewModels: unknown) =>
      (await api<{ agent: AgentDetails }>('POST', '/api/agents', member.token, { name, provider: 'claude', model: 'sonnet', permissions: 'read_only', reviewModels })).body.agent;
    const agents = () => t.services.agents as unknown as AgentsService;
    // the fake Claude plugin reads its account state from here (connected by default)
    beforeAll(() => void fakeState());

    it('stores the agent setting and refuses a concrete reviewer the provider does not have', async () => {
      const agent = await reviewerAgent('Reviewer setting', [{ kind: 'different_from_author' }]);
      expect(agent.reviewModels).toEqual([{ kind: 'different_from_author' }]);
      const bad = await api('PATCH', `/api/agents/${agent.id}`, member.token, { reviewModels: [{ kind: 'model', provider: 'codex', model: 'opus' }] });
      expect(bad.status).toBe(400);
      // PLQ-541: up to 3 reviewers
      const two = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, member.token, { reviewModels: [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex' }] });
      expect(two.body.agent.reviewModels).toHaveLength(2);
      const four = await api('PATCH', `/api/agents/${agent.id}`, member.token, { reviewModels: new Array(4).fill({ kind: 'different_from_author' }) });
      expect(four.status).toBe(400);
      const ok = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, member.token, { reviewModels: [{ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }] });
      expect(ok.body.agent.reviewModels).toEqual([{ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }]);
      const off = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, member.token, { reviewModels: null });
      expect(off.body.agent.reviewModels).toBeNull();
    });

    it('"different from the author": code written with Claude is reviewed with Codex, and the run says so', async () => {
      await fakeScenario(member.user.id, 'text');
      await setLimits('codex', 10);
      const agent = await reviewerAgent('Reviewer auto', [{ kind: 'different_from_author' }]);
      const handle = await agents().runAgent(agent.id, { prompt: 'Review', actingUserId: member.user.id, context: { authorModels: [{ provider: 'claude', model: 'sonnet' }] } });
      expect(handle).toMatchObject({ provider: 'codex', model: 'default', reviewer: { reason: 'other_provider', provider: 'codex', model: 'default' } });
      expect(await handle.done).toMatchObject({ status: 'succeeded', result: expect.stringContaining('Codex says:') });
      expect(await runRow(handle.runId)).toMatchObject({ provider: 'codex', model: 'default', context: { reviewer: { reason: 'other_provider' } } });
      const events = await t.db<{ data: { type: string; text?: string } }[]>`SELECT data FROM agent_run_events WHERE run_id = ${handle.runId} ORDER BY seq`;
      expect(events.map((e) => e.data.text ?? '')).toContain('Review with Codex default; the code was written with Claude sonnet.');
    });

    it('a provider at 95 % of the payer limit is skipped: another model of the author provider, with a notice', async () => {
      await setLimits('codex', 96);
      const agent = await reviewerAgent('Reviewer limit', [{ kind: 'different_from_author' }]);
      const handle = await agents().runAgent(agent.id, { prompt: 'Review', actingUserId: member.user.id, context: { authorModels: [{ provider: 'claude', model: 'sonnet' }] } });
      expect(handle).toMatchObject({ provider: 'claude', model: 'opus', reviewer: { reason: 'other_model', skipped: [{ provider: 'codex', why: 'limit', usedPercent: 96 }] } });
      await handle.done;
      await setLimits('codex', 10);
    });

    it('a concrete reviewer never falls back: a used-up Codex limit blocks the run ("Hand off…", D9)', async () => {
      await setLimits('codex', 100);
      const agent = await reviewerAgent('Reviewer concrete', [{ kind: 'model', provider: 'codex' }]);
      const handle = await agents().runAgent(agent.id, { prompt: 'Review', actingUserId: member.user.id });
      expect(handle).toMatchObject({ provider: 'codex', reviewer: { reason: 'model' } });
      const done = await handle.done;
      expect(done.status).toBe('failed');
      expect(done.error).toMatch(/Codex is used up/);
      expect((await runRow(handle.runId)).provider).toBe('codex');
      await setLimits('codex', 10);
    });

    it('an explicit run provider / model wins over the reviewer rule; reviewer: null switches it off', async () => {
      await fakeScenario(member.user.id, 'text');
      const agent = await reviewerAgent('Reviewer explicit', [{ kind: 'model', provider: 'codex' }]);
      const explicit = await agents().runAgent(agent.id, { prompt: 'x', actingUserId: member.user.id, provider: 'claude', model: 'opus' });
      expect(explicit).toMatchObject({ provider: 'claude', model: 'opus' });
      expect(explicit.reviewer).toBeUndefined();
      await explicit.done;
      const off = await agents().runAgent(agent.id, { prompt: 'x', actingUserId: member.user.id, reviewer: null });
      expect(off).toMatchObject({ provider: 'claude', model: 'sonnet' });
      await off.done;
    });

    it('PLQ-541: a second reviewer of the same review avoids the model the first one took', async () => {
      await setLimits('codex', 10);
      const agent = await reviewerAgent('Reviewer second', [{ kind: 'different_from_author' }]);
      const handle = await agents().runAgent(agent.id, {
        prompt: 'Review',
        actingUserId: member.user.id,
        context: { authorModels: [{ provider: 'claude', model: 'sonnet' }], otherReviewers: [{ provider: 'codex', model: 'default' }] },
      });
      expect(handle).toMatchObject({ provider: 'claude', model: 'opus', reviewer: { reason: 'other_model', authors: [{ provider: 'claude', model: 'sonnet' }] } });
      await handle.done;
    });

    it('the authors of a task are the runs behind its result versions (D28)', async () => {
      const agent = await reviewerAgent('Author source', null);
      const [run] = await t.db<{ id: string }[]>`
        INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, model, status) VALUES (${agent.id}, ${agent.orgId}, ${member.user.id}, 'x', 'codex', 'gpt-6.2-sol', 'succeeded') RETURNING id`;
      const taskId = crypto.randomUUID();
      const [review] = await t.db<{ id: string }[]>`
        INSERT INTO agent_result_reviews (org_id, agent_id, task_id, workspace, base_sha) VALUES (${agent.orgId}, ${agent.id}, ${taskId}, ${`/tmp/ws-${taskId}`}, 'abc') RETURNING id`;
      await t.db`INSERT INTO agent_result_versions (review_id, org_id, version, run_id, commit_sha, tree_sha) VALUES (${review!.id}, ${agent.orgId}, 1, ${run!.id}, 'c1', 't1')`;
      expect(await repo.codeAuthorsOfTask(t.db, taskId)).toEqual([{ provider: 'codex', model: 'gpt-6.2-sol' }]);
    });
  });
});
