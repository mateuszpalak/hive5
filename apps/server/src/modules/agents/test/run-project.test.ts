import { readFile, rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-609 (PLQ-604 e2, g1): a run carries its project (`agent_runs.project_id`, migration 284):
 * set when it starts from the run's own project, the task's, the workflow run's or the channel's
 * project; run lists filter by it (`?projectId=<id>` / `none`); the migration backfills old runs.
 */

let t: TestApp;
let ala: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let agent: AgentDetails;
let shopId: Id;
let docsId: Id;
let shopChannelId: Id;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function startAndWait(context: Record<string, unknown>, prompt = 'hello'): Promise<AgentRunDetails> {
  const handle = await t.services.agents.runAgent(agent.id, { prompt, actingUserId: ala.user.id, context: context as never });
  await handle.done;
  await t.bus.idle();
  return (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${handle.runId}`, ala.token)).body.run;
}

const runIds = (runs: AgentRunDetails[]) => runs.map((r) => r.id);

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@example.com', 'Ala Kowalska');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ala.token, { name: 'Builder', permissions: 'full' })).body.agent;
  shopId = (await api<{ project: { id: Id } }>('POST', '/api/projects', ala.token, { name: 'Shop' })).body.project.id;
  docsId = (await api<{ project: { id: Id } }>('POST', '/api/projects', ala.token, { name: 'Docs' })).body.project.id;
  const [channel] = await t.db<{ id: Id }[]>`
    INSERT INTO chat_channels (org_id, project_id, kind, name, created_by) VALUES (${orgId}, ${shopId}, 'public', 'shop-dev', ${ala.user.id}) RETURNING id`;
  shopChannelId = channel!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
});

describe('PLQ-609: the project of a run', () => {
  it('is set at start and run lists filter by it', async () => {
    const own = await startAndWait({ projectId: docsId });
    const fromChannel = await startAndWait({ channelId: shopChannelId });
    // the run's own project wins over the channel's
    const both = await startAndWait({ projectId: docsId, channelId: shopChannelId });
    const none = await startAndWait({});
    expect(own.projectId).toBe(docsId);
    expect(fromChannel.projectId).toBe(shopId);
    expect(both.projectId).toBe(docsId);
    expect(none.projectId).toBeNull();

    const list = async (query: string) => (await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/runs${query}`, ala.token)).body.runs;
    expect(runIds(await list(`?projectId=${docsId}`)).sort()).toEqual([own.id, both.id].sort());
    expect(runIds(await list(`?projectId=${shopId}`))).toEqual([fromChannel.id]);
    expect(runIds(await list('?projectId=none'))).toEqual([none.id]);
    expect(runIds(await list('')).length).toBe(4);
    // the agent's own run history takes the same filter
    const agentRuns = await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/${agent.id}/runs?projectId=${shopId}`, ala.token);
    expect(runIds(agentRuns.body.runs)).toEqual([fromChannel.id]);

    expect((await api('GET', '/api/agents/runs?projectId=shop', ala.token)).status).toBe(400);
  });

  it('migration 284 backfills existing runs once, only from projects of the run organization', async () => {
    const [otherOrg] = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Other', ${`other-${Date.now()}`}) RETURNING id`;
    const [foreign] = await t.db<{ id: Id }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${otherOrg!.id}, 'Foreign', 'foreign') RETURNING id`;
    const insert = async (context: object) => {
      const [row] = await t.db<{ id: Id }[]>`
        INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider, finished_at)
        VALUES (${agent.id}, ${orgId}, ${ala.user.id}, 'succeeded', 'old', ${t.db.json(context as never)}, 'claude', now()) RETURNING id`;
      return row!.id;
    };
    const ownCtx = await insert({ projectId: docsId, channelId: shopChannelId });
    const channelCtx = await insert({ channelId: shopChannelId });
    const foreignCtx = await insert({ projectId: foreign!.id });
    const garbage = await insert({ projectId: 'not-a-uuid', channelId: 42 });

    const sql = await readFile(new URL('../migrations/284_agents_run_project.sql', import.meta.url), 'utf8');
    await t.db.unsafe(sql);
    await t.db.unsafe(sql); // idempotent

    const rows = await t.db<{ id: Id; projectId: Id | null }[]>`SELECT id, project_id FROM agent_runs WHERE id = ANY(${[ownCtx, channelCtx, foreignCtx, garbage]}::uuid[])`;
    const byId = new Map(rows.map((r) => [r.id, r.projectId]));
    expect(byId.get(ownCtx)).toBe(docsId);
    expect(byId.get(channelCtx)).toBe(shopId);
    expect(byId.get(foreignCtx)).toBeNull();
    expect(byId.get(garbage)).toBeNull();
  });
});
