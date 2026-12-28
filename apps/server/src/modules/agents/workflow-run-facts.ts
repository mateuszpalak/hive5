import { EMPTY_USAGE_TOTALS, isUuid, type AgentsUsageService, type Id, type IsoDate, type WorkflowRunFacts } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { reviewGithubRepo } from './review-push.ts';
import { stepsWaitingForPerson, taskAgentFacts } from './task-facts.ts';
import { createUsageService, usageByWorkflowRun } from './usage.ts';

async function workflowRunFacts(db: Queryable, orgId: Id, workflowRunIds: Id[]): Promise<Map<Id, WorkflowRunFacts>> {
  const facts = new Map<Id, WorkflowRunFacts>();
  if (!workflowRunIds.length) return facts;
  const agentRuns = db`
    SELECT context ->> 'workflowRunId' AS workflow_run_id, id AS run_id, finished_at FROM agent_runs
    WHERE context ? 'workflowRunId' AND context ->> 'workflowRunId' = ANY(${workflowRunIds}::text[]) AND org_id = ${orgId}`;
  const [usage, revisions, approvals] = await Promise.all([
    usageByWorkflowRun(db, orgId, workflowRunIds),
    db<{ workflowRunId: Id; at: IsoDate }[]>`
      SELECT ar.workflow_run_id, v.created_at AS at FROM (${agentRuns}) ar
      JOIN agent_result_versions v ON v.run_id = ar.run_id AND v.feedback IS NOT NULL`,
    db<{ workflowRunId: Id; from: IsoDate; to: IsoDate | null }[]>`
      SELECT ar.workflow_run_id, a.created_at AS "from", coalesce(a.decided_at, ar.finished_at) AS "to" FROM (${agentRuns}) ar
      JOIN agent_approvals a ON a.run_id = ar.run_id`,
  ]);
  const of = (id: Id): WorkflowRunFacts => {
    let found = facts.get(id);
    if (!found) facts.set(id, (found = { usage: { ...EMPTY_USAGE_TOTALS }, revisedAt: [], approvalWaits: [] }));
    return found;
  };
  for (const [id, totals] of usage) of(id).usage = totals;
  for (const r of revisions) of(r.workflowRunId).revisedAt.push(r.at);
  for (const a of approvals) of(a.workflowRunId).approvalWaits.push({ from: a.from, to: a.to });
  return facts;
}

async function workflowRunsOnBranch(ctx: ModuleContext, input: { orgId: Id; githubRepo: string; branch: string }): Promise<Id[]> {
  const rows = await ctx.db<{ workflowRunId: string; runId: Id; projectId: Id | null }[]>`
    SELECT DISTINCT ON (context ->> 'workflowRunId', project_id, repo_id) context ->> 'workflowRunId' AS workflow_run_id, id AS run_id, project_id
    FROM agent_runs
    WHERE org_id = ${input.orgId} AND branch = ${input.branch} AND context ? 'workflowRunId'
    ORDER BY context ->> 'workflowRunId', project_id, repo_id, started_at DESC
    LIMIT 200`;
  const wanted = input.githubRepo.toLowerCase();
  const out = new Set<Id>();
  for (const row of rows) {
    if (!isUuid(row.workflowRunId) || out.has(row.workflowRunId)) continue;
    const repo = await reviewGithubRepo(ctx, { orgId: input.orgId, projectId: row.projectId, runId: row.runId });
    if (repo?.toLowerCase() === wanted) out.add(row.workflowRunId);
  }
  return [...out];
}

async function workflowRunBranches(ctx: ModuleContext, input: { orgId: Id; workflowRunId: Id }): Promise<{ githubRepo: string; branch: string }[]> {
  const rows = await ctx.db<{ branch: string; runId: Id; projectId: Id | null }[]>`
    SELECT DISTINCT ON (branch, project_id, repo_id) branch, id AS run_id, project_id
    FROM agent_runs
    WHERE org_id = ${input.orgId} AND context ? 'workflowRunId' AND context ->> 'workflowRunId' = ${input.workflowRunId} AND branch IS NOT NULL
    ORDER BY branch, project_id, repo_id, started_at DESC
    LIMIT 20`;
  const out: { githubRepo: string; branch: string }[] = [];
  for (const { branch, runId, projectId } of rows) {
    const githubRepo = await reviewGithubRepo(ctx, { orgId: input.orgId, projectId, runId });
    if (githubRepo) out.push({ githubRepo, branch });
  }
  return out;
}

export const createAgentsUsage = (ctx: ModuleContext): AgentsUsageService => ({
  ...createUsageService(ctx.db),
  workflowRunFacts: (orgId, workflowRunIds) => workflowRunFacts(ctx.db, orgId, workflowRunIds),
  workflowRunsOnBranch: (input) => workflowRunsOnBranch(ctx, input),
  workflowRunBranches: (input) => workflowRunBranches(ctx, input),
  stepsWaitingForPerson: (orgId, workflowRunIds) => stepsWaitingForPerson(ctx.db, orgId, workflowRunIds),
  taskAgentFacts: (input) => taskAgentFacts(ctx, input),
});
