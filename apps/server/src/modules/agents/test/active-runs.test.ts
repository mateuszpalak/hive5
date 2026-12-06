import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * D80: `GET /api/agents/runs/active` lists the active runs the viewer pays for (their own and the
 * ones handed off to them), with the run's worktree (`cwd`, `branch`, `repoName`): the Agents
 * section of the sidebar groups them by device. Finished runs and other people's runs stay out.
 */

let t: TestApp;
let ala: AuthTokenResponse;
let bob: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let agent: AgentDetails;
let repoId: Id;

const DEVICE = '11111111-2222-4333-8444-555555555555';

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function insertRun(input: { acting: Id; executor?: Id; status: string; runner?: string; cwd?: string | null; branch?: string | null; repo?: Id | null }): Promise<Id> {
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, executor_user_id, status, prompt, context, provider, runner, runtime, cwd, branch, repo_id, finished_at)
    VALUES (${agent.id}, ${orgId}, ${input.acting}, ${input.executor ?? null}, ${input.status}, 'fix the build', ${t.db.json({} as never)}, 'claude',
      ${input.runner ?? `device:${DEVICE}`}, 'device', ${input.cwd ?? null}, ${input.branch ?? null}, ${input.repo ?? null},
      ${['succeeded', 'failed', 'cancelled'].includes(input.status) ? t.db`now()` : null})
    RETURNING id`;
  return row!.id;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@active-runs.test', 'Ala');
  bob = await t.login('bob@active-runs.test', 'Bob');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ala.token, { name: 'Builder', permissions: 'full' })).body.agent;
  const projectId = (await api<{ project: { id: Id } }>('POST', '/api/projects', ala.token, { name: 'Shop' })).body.project.id;
  const [repo] = await t.db<{ id: Id }[]>`
    INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, is_primary)
    VALUES (${orgId}, ${projectId}, 'shop-web', 'shop-web', 'path', '/srv/shop-web', true) RETURNING id`;
  repoId = repo!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('D80: the active runs of the viewer', () => {
  it('lists the runs the viewer pays for that are still active, with their worktree', async () => {
    const working = await insertRun({ acting: ala.user.id, status: 'running', cwd: `device:${DEVICE}:/Users/ala/shop-web`, branch: 'feat/cart', repo: repoId });
    const waiting = await insertRun({ acting: ala.user.id, status: 'waiting_for_runner', runner: 'my-device' });
    // handed off to Ala: it runs on her device and her limit (D9)
    const handedOff = await insertRun({ acting: bob.user.id, executor: ala.user.id, status: 'blocked' });
    await insertRun({ acting: ala.user.id, status: 'succeeded' });
    const bobs = await insertRun({ acting: bob.user.id, status: 'running' });

    const res = await api<{ runs: AgentRunDetails[] }>('GET', '/api/agents/runs/active', ala.token);
    expect(res.status).toBe(200);
    expect(res.body.runs.map((r) => r.id).sort()).toEqual([working, waiting, handedOff].sort());
    const run = res.body.runs.find((r) => r.id === working)!;
    expect(run).toMatchObject({ runner: `device:${DEVICE}`, cwd: `device:${DEVICE}:/Users/ala/shop-web`, branch: 'feat/cart', repoName: 'shop-web', status: 'running' });
    expect(res.body.runs.find((r) => r.id === waiting)).toMatchObject({ runner: 'my-device', cwd: null, branch: null, repoName: null });

    const forBob = await api<{ runs: AgentRunDetails[] }>('GET', '/api/agents/runs/active', bob.token);
    expect(forBob.body.runs.map((r) => r.id)).toEqual([bobs]);
  });

  it('the run page carries the branch too', async () => {
    const id = await insertRun({ acting: ala.user.id, status: 'running', branch: 'hive/task-7' });
    const res = await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${id}`, ala.token);
    expect(res.body.run.branch).toBe('hive/task-7');
  });

  it('needs a signed-in member', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/agents/runs/active' });
    expect(res.statusCode).toBe(401);
  });
});
