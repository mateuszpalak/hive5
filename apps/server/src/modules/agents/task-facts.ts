import { EMPTY_USAGE_TOTALS, type AgentRunContext, type Id, type IsoDate, type RunStatus, type TaskAgentFacts, type TaskAgentWaiting, type UsageTotals } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { runTotals } from './usage.ts';
import { titleOf } from './work.ts';

const MAX_RUNS = 500;

interface TaskRunRow {
  id: Id;
  orgId: Id;
  agentId: Id;
  actingUserId: Id;
  executorUserId: Id | null;
  status: RunStatus;
  context: AgentRunContext;
  prompt: string;
  startedAt: IsoDate;
  approverId: Id | null;
  approvalSince: IsoDate | null;
  planDeciderId: Id | null;
  paused: boolean;
}

const notPaused = (db: Queryable) => db`NOT EXISTS (SELECT 1 FROM agent_run_pauses pa WHERE pa.run_id = r.id AND pa.status IN ('pending', 'scheduled'))`;

export async function stepsWaitingForPerson(db: Queryable, orgId: Id, workflowRunIds: Id[]): Promise<{ workflowRunId: Id; nodeId: string }[]> {
  if (!workflowRunIds.length) return [];
  return db<{ workflowRunId: Id; nodeId: string }[]>`
    SELECT DISTINCT r.context ->> 'workflowRunId' AS workflow_run_id, r.context ->> 'workflowNodeId' AS node_id
    FROM agent_runs r
    WHERE r.org_id = ${orgId} AND r.status = 'blocked' AND r.context ? 'workflowRunId' AND r.context ->> 'workflowRunId' = ANY(${workflowRunIds}::text[])
      AND r.context ->> 'workflowNodeId' IS NOT NULL AND ${notPaused(db)}`;
}

function runsOfTask(db: Queryable, orgId: Id, workflowRunIds: Id[], runIds: Id[]): Promise<TaskRunRow[]> {
  return db<TaskRunRow[]>`
    SELECT r.id, r.org_id, r.agent_id, r.acting_user_id, r.executor_user_id, r.status, left(r.prompt, 1000) AS prompt, r.started_at,
      jsonb_strip_nulls(jsonb_build_object('channelId', r.context -> 'channelId', 'taskId', r.context -> 'taskId', 'workflowRunId', r.context -> 'workflowRunId',
        'workflowNodeId', r.context -> 'workflowNodeId', 'runTitle', r.context -> 'runTitle')) AS context,
      ap.acting_user_id AS approver_id, ap.created_at AS approval_since, pl.acting_user_id AS plan_decider_id, NOT ${notPaused(db)} AS paused
    FROM agent_runs r
    LEFT JOIN LATERAL (SELECT acting_user_id, created_at FROM agent_approvals WHERE run_id = r.id AND status = 'pending' ORDER BY created_at LIMIT 1) ap ON r.status = 'blocked'
    LEFT JOIN agent_run_plans pl ON pl.run_id = r.id AND pl.status = 'pending' AND r.status = 'blocked'
    WHERE r.org_id = ${orgId}
      AND (r.id = ANY(${runIds}::uuid[]) OR (r.context ? 'workflowRunId' AND r.context ->> 'workflowRunId' = ANY(${workflowRunIds}::text[])))
    ORDER BY r.started_at DESC LIMIT ${MAX_RUNS}`;
}

function waitingOf(run: TaskRunRow, viewerId: Id, readable: boolean): TaskAgentWaiting {
  const { workflowRunId, workflowNodeId } = run.context;
  return {
    runId: run.id,
    workflowRunId: workflowRunId ?? null,
    nodeId: workflowNodeId ?? null,
    reason: !readable ? null : run.approverId ? 'approval' : run.planDeciderId ? 'plan' : 'question',
    title: readable ? titleOf(run) : null,
    mine: (run.approverId ?? run.planDeciderId ?? run.actingUserId) === viewerId,
    since: run.approvalSince ?? run.startedAt,
  };
}

function addUsage(sum: UsageTotals, run: UsageTotals): UsageTotals {
  return {
    turns: sum.turns + run.turns,
    inputTokens: sum.inputTokens + run.inputTokens,
    outputTokens: sum.outputTokens + run.outputTokens,
    cacheReadTokens: sum.cacheReadTokens + run.cacheReadTokens,
    cacheWriteTokens: sum.cacheWriteTokens + run.cacheWriteTokens,
    costUsd: Math.round((sum.costUsd + run.costUsd) * 1e6) / 1e6,
    costPartial: sum.costPartial || run.costPartial,
  };
}

export async function taskAgentFacts(ctx: ModuleContext, input: { orgId: Id; viewerId: Id; workflowRunIds: Id[]; runIds: Id[] }): Promise<TaskAgentFacts> {
  const role = await ctx.auth.getOrgRole(input.viewerId, input.orgId);
  const runs = role ? await runsOfTask(ctx.db, input.orgId, input.workflowRunIds, input.runIds) : [];
  const seen = await createRunAccess(ctx).levels(input.viewerId, runs, role);
  const counted = seen.filter(({ level }) => level === 'content' || level === 'usage').map(({ run }) => run.id);
  const totals = await runTotals(ctx.db, counted);
  return {
    waiting: seen.filter(({ run }) => run.status === 'blocked' && !run.paused).map(({ run, level }) => waitingOf(run, input.viewerId, level === 'content')),
    usage: [...totals.values()].reduce(addUsage, { ...EMPTY_USAGE_TOTALS }),
    countedRuns: counted.length,
    hiddenRuns: runs.length - counted.length,
  };
}
