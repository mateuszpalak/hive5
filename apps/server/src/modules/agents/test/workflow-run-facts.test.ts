import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

let t: TestApp;
let orgId: Id;
let userId: Id;
let agentId: Id;
let projectId: Id;
let repoId: Id;

const insertedId = async (rows: Promise<{ id: Id }[]>): Promise<Id> => (await rows)[0]!.id;

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents'] });
  const s = await t.login('ala@example.com', 'Ala');
  userId = s.user.id;
  orgId = ((await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(s.token) })).json() as { orgs: { id: Id }[] }).orgs[0]!.id;
  agentId = await insertedId(t.db<{ id: Id }[]>`
    INSERT INTO agents (org_id, slug, name, owner_id) VALUES (${orgId}, 'writer', 'Writer', ${userId}) RETURNING id`);
  projectId = await insertedId(t.db<{ id: Id }[]>`INSERT INTO projects (org_id, slug, name) VALUES (${orgId}, 'app', 'App') RETURNING id`);
  repoId = await insertedId(t.db<{ id: Id }[]>`
    INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo)
    VALUES (${orgId}, ${projectId}, 'app', 'App', 'other', 'github', 'Acme/App', 'Acme/App') RETURNING id`);
});

afterAll(() => t.close());

async function agentRun(workflowRunId: Id | null, branch: string | null): Promise<Id> {
  const context = workflowRunId ? { workflowRunId } : {};
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, context, branch, project_id, repo_id, finished_at)
    VALUES (${agentId}, ${orgId}, ${userId}, 'x', 'fake', 'succeeded', ${t.db.json(context)}, ${branch}, ${projectId}, ${repoId}, now()) RETURNING id`;
  return row!.id;
}

describe('facts about the agent runs of a workflow run (PLQ-918)', () => {
  it('sums usage, marks an unknown price and gives the approvals and revisions of its runs only', async () => {
    const [workflowRunId, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const run = await agentRun(workflowRunId, null);
    const usage = (runId: Id, wf: Id, turn: number, cost: number | null) =>
      t.db`INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, input_tokens, output_tokens, cost_usd, workflow_run_id)
           VALUES (${runId}, ${agentId}, ${orgId}, ${userId}, ${turn}, 'fake', 10, 5, ${cost}, ${wf})`;
    await usage(run, workflowRunId, 1, 1.25);
    await usage(run, workflowRunId, 2, null);
    await usage(await agentRun(other, null), other, 1, 9);
    await t.db`INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, status, created_at, decided_at)
               VALUES (${run}, ${agentId}, ${orgId}, ${userId}, 'tool', 'x', 'approved', '2026-12-01T10:00:00Z', '2026-12-01T10:05:00Z')`;
    const facts = await t.services.agents.usage.workflowRunFacts(orgId, [workflowRunId]);
    expect([...facts.keys()]).toEqual([workflowRunId]);
    expect(facts.get(workflowRunId)).toMatchObject({
      usage: { turns: 2, costUsd: 1.25, costPartial: true },
      revisedAt: [],
      approvalWaits: [{ from: '2026-12-01T10:00:00.000Z', to: '2026-12-01T10:05:00.000Z' }],
    });
    expect((await t.services.agents.usage.workflowRunFacts(orgId, [])).size).toBe(0);
  });

  it('finds the workflow runs behind a branch of one GitHub repository', async () => {
    const workflowRunId = crypto.randomUUID();
    await agentRun(workflowRunId, 'hive/a');
    await agentRun(null, 'hive/a');
    await agentRun(crypto.randomUUID(), 'hive/b');
    const on = (githubRepo: string, branch: string) => t.services.agents.usage.workflowRunsOnBranch({ orgId, githubRepo, branch });
    expect(await on('acme/app', 'hive/a')).toEqual([workflowRunId]);
    expect(await on('acme/other', 'hive/a')).toEqual([]);
    expect(await on('acme/app', 'hive/c')).toEqual([]);
  });

  it('gives the branches of one workflow run with their GitHub repository', async () => {
    const workflowRunId = crypto.randomUUID();
    await agentRun(workflowRunId, 'hive/mine');
    await agentRun(workflowRunId, 'hive/mine');
    await agentRun(workflowRunId, null);
    await agentRun(crypto.randomUUID(), 'hive/theirs');
    expect(await t.services.agents.usage.workflowRunBranches({ orgId, workflowRunId })).toEqual([{ githubRepo: 'Acme/App', branch: 'hive/mine' }]);
    expect(await t.services.agents.usage.workflowRunBranches({ orgId: crypto.randomUUID(), workflowRunId })).toEqual([]);
  });
});
