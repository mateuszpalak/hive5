import type { Id, ProjectTaskStagesResponse, PullRequestState, TaskProgress, TaskWaitingItem, WorkflowGraph } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import type { WorkflowEngine } from '../engine.ts';
import { pullRequestStatesOfRuns } from '../merge/store.ts';
import { isRunParticipant } from '../participants.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { runThatCounts, stagesOfNodes, taskStages, waitingKindOf, type StageRun, type StageStep } from './stages.ts';

const MAX_RUNS_PER_TASK = 10;
const MAX_WAITING = 20;

type TaskStageRun = StageRun & { taskId: Id; workflowId: Id; workflowVersion: number };
type LatestStep = StageStep & { runId: Id; updatedAt: string };

function runsOfProject(db: Queryable, projectId: Id): Promise<TaskStageRun[]> {
  return db<TaskStageRun[]>`
    SELECT * FROM (
      SELECT r.id, r.task_id, r.workflow_id, r.workflow_version, r.status, coalesce(r.flow_id, r.id) AS flow_id, r.started_at,
             row_number() OVER (PARTITION BY r.task_id ORDER BY r.started_at DESC) AS place
      FROM workflow_runs r WHERE r.project_id = ${projectId} AND r.task_id IS NOT NULL
    ) recent WHERE place <= ${MAX_RUNS_PER_TASK}`;
}

const versionKey = (run: { workflowId: Id; workflowVersion: number }) => `${run.workflowId}@${run.workflowVersion}`;

async function graphsOf(db: Queryable, runs: readonly TaskStageRun[]): Promise<Map<string, WorkflowGraph>> {
  const versions = [...new Map(runs.map((r) => [versionKey(r), r])).values()];
  if (!versions.length) return new Map();
  const rows = await db<{ workflowId: Id; version: number; graph: WorkflowGraph }[]>`
    SELECT v.workflow_id, v.version, v.graph FROM workflow_versions v
    JOIN unnest(${versions.map((v) => v.workflowId)}::uuid[], ${versions.map((v) => v.workflowVersion)}::int[]) AS wanted (workflow_id, version)
      ON wanted.workflow_id = v.workflow_id AND wanted.version = v.version`;
  return new Map(rows.map((r) => [versionKey({ workflowId: r.workflowId, workflowVersion: r.version }), r.graph]));
}

async function latestStepsOfRuns(db: Queryable, runIds: Id[]): Promise<LatestStep[]> {
  if (!runIds.length) return [];
  return db<LatestStep[]>`
    SELECT DISTINCT ON (run_id, node_id) run_id, node_id, node_kind, status, updated_at, coalesce(output -> 'waiting' = 'true'::jsonb, false) AS asks_person,
      CASE WHEN status = 'blocked' THEN jsonb_strip_nulls(jsonb_build_object('payerBlocked', meta -> 'payerBlocked', 'payerId', meta -> 'payerId', 'error', meta -> 'error',
        'flowBudgetParked', meta -> 'flowBudgetParked', 'runnerHold', meta -> 'runnerHold', 'taskId', meta -> 'taskId')) ELSE '{}'::jsonb END AS meta
    FROM workflow_steps WHERE run_id IN ${db(runIds)}
    ORDER BY run_id, node_id, attempt DESC`;
}

function groupBy<T, V>(rows: readonly T[], keyOf: (row: T) => string, valueOf: (row: T) => V): Map<string, V[]> {
  const out = new Map<string, V[]>();
  for (const row of rows) {
    const group = out.get(keyOf(row));
    if (group) group.push(valueOf(row));
    else out.set(keyOf(row), [valueOf(row)]);
  }
  return out;
}

async function agentWaitsOf(ctx: ModuleContext, orgId: Id, runIds: Id[]): Promise<Map<string, string[]>> {
  const waits = (await ctx.services.optional('agents')?.usage.stepsWaitingForPerson(orgId, runIds)) ?? [];
  return groupBy(
    waits,
    (w) => w.workflowRunId,
    (w) => w.nodeId,
  );
}

export async function projectTaskStages(ctx: ModuleContext, orgId: Id, projectId: Id): Promise<Required<ProjectTaskStagesResponse>> {
  const runs = await runsOfProject(ctx.db, projectId);
  const [graphs, pullRequests] = await Promise.all([
    graphsOf(ctx.db, runs),
    pullRequestStatesOfRuns(
      ctx.db,
      runs.map((r) => r.id),
    ),
  ]);
  const statesOf = groupBy(
    pullRequests,
    (p) => p.runId,
    (p) => p.state,
  );
  const graphOf = (run: TaskStageRun) => graphs.get(versionKey(run));
  const withStages = runs.filter((r) => statesOf.has(r.id) || (graphOf(r) && stagesOfNodes(graphOf(r)!).size));
  const chosen = [
    ...groupBy(
      withStages,
      (r) => r.taskId,
      (r) => r,
    ).values(),
  ].flatMap((ofTask) => runThatCounts(ofTask) ?? []);
  const activeIds = chosen.filter((r) => r.status === 'running' || r.status === 'blocked').map((r) => r.id);
  const [steps, agentWaits] = await Promise.all([
    latestStepsOfRuns(
      ctx.db,
      chosen.map((r) => r.id),
    ),
    agentWaitsOf(ctx, orgId, activeIds),
  ]);
  const stepsOf = groupBy(
    steps,
    (s) => s.runId,
    (s) => s,
  );
  const board: Required<ProjectTaskStagesResponse> = { stages: {}, allStages: {} };
  for (const run of chosen) {
    const graph = graphOf(run);
    if (!graph) continue;
    const { stages, current } = taskStages({ graph, run, steps: stepsOf.get(run.id) ?? [], pullRequests: statesOf.get(run.id) ?? [], agentWaits: new Set(agentWaits.get(run.id)) });
    if (current) board.stages[run.taskId] = current;
    if (stages.length) board.allStages[run.taskId] = stages;
  }
  return board;
}

type ViewedRun = RunRow & { workflowName: string; readable: boolean; graph: WorkflowGraph };

async function isMine(ctx: ModuleContext, engine: WorkflowEngine, run: RunRow, step: LatestStep, kind: TaskWaitingItem['kind'], viewerId: Id): Promise<boolean> {
  const principal = run.actingUserId === viewerId || (run.startedByKind === 'user' && run.startedById === viewerId);
  switch (kind) {
    case 'gate': {
      const approval = (await store.listApprovals(ctx.db, run.id)).find((a) => a.nodeId === step.nodeId && a.status === 'pending');
      return !!approval && (await engine.gateAccess(approval, run, viewerId)).canDecide;
    }
    case 'human_task': {
      const taskId = step.meta['taskId'];
      const task = typeof taskId === 'string' ? await ctx.services.optional('tasks')?.getTask(taskId) : null;
      return task?.assignee?.kind === 'user' && task.assignee.id === viewerId;
    }
    case 'payer':
      return step.meta['payerId'] === viewerId;
    default:
      return principal;
  }
}

async function waitingSteps(ctx: ModuleContext, engine: WorkflowEngine, runs: ViewedRun[], steps: LatestStep[], viewerId: Id): Promise<TaskWaitingItem[]> {
  const out: TaskWaitingItem[] = [];
  for (const step of steps) {
    const run = runs.find((r) => r.id === step.runId);
    const kind = waitingKindOf(step);
    if (!run || !kind) continue;
    out.push({
      key: `${run.id}:${step.nodeId}`,
      kind: run.readable ? kind : null,
      title: run.readable ? run.graph.nodes.find((n) => n.id === step.nodeId)?.label || step.nodeId : null,
      mine: run.readable && (await isMine(ctx, engine, run, step, kind, viewerId)),
      since: step.updatedAt,
      workflowRunId: run.id,
      nodeId: step.nodeId,
      agentRunId: null,
    });
  }
  return out;
}

const isActive = (run: Pick<RunRow, 'status'>) => run.status === 'running' || run.status === 'blocked' || run.status === 'pending';

export async function taskProgress(ctx: ModuleContext, engine: WorkflowEngine, input: { orgId: Id; taskId: Id; viewerId: Id; agentRunIds: Id[] }): Promise<TaskProgress | null> {
  const { orgId, taskId, viewerId } = input;
  const rows = await store.listRunRows(ctx.db, { orgId, taskId, viewerId, limit: MAX_RUNS_PER_TASK });
  if (!rows.length) return null;
  const runs: ViewedRun[] = [];
  for (const run of rows) {
    runs.push({ ...run, readable: run.participant || (await isRunParticipant(ctx, run, viewerId)), graph: await engine.graphFor(run.workflowId, run.workflowVersion) });
  }
  const runIds = runs.map((r) => r.id);
  const pullRequests = await pullRequestStatesOfRuns(ctx.db, runIds);
  const statesOf = (runId: Id): PullRequestState[] => pullRequests.filter((p) => p.runId === runId).map((p) => p.state);
  const candidates = runs.map((r) => ({ ...r, flowId: r.flowId ?? r.id }));
  const counted = runThatCounts(candidates.filter((r) => stagesOfNodes(r.graph).size || statesOf(r.id).length));
  const shown = counted ?? runThatCounts(candidates)!;
  const activeIds = runs.filter(isActive).map((r) => r.id);
  const [steps, facts, agentWaits] = await Promise.all([
    latestStepsOfRuns(ctx.db, [...new Set([...activeIds, shown.id])]),
    ctx.services.optional('agents')?.usage.taskAgentFacts({ orgId, viewerId, workflowRunIds: runIds, runIds: input.agentRunIds }) ?? null,
    agentWaitsOf(ctx, orgId, activeIds),
  ]);
  const { stages, current } = taskStages({
    graph: shown.graph,
    run: shown,
    steps: steps.filter((s) => s.runId === shown.id),
    pullRequests: statesOf(shown.id),
    agentWaits: new Set(agentWaits.get(shown.id)),
  });
  const waiting = [
    ...(await waitingSteps(
      ctx,
      engine,
      runs.filter(isActive),
      steps.filter((s) => activeIds.includes(s.runId)),
      viewerId,
    )),
    ...(facts?.waiting ?? []).map((w): TaskWaitingItem => ({
      key: w.runId,
      kind: w.reason,
      title: w.title,
      mine: w.mine,
      since: w.since,
      workflowRunId: w.workflowRunId,
      nodeId: w.nodeId,
      agentRunId: w.runId,
    })),
  ];
  return {
    run: { id: shown.id, workflowName: shown.workflowName, status: shown.status, readable: shown.readable },
    stages,
    current,
    waiting: waiting.toSorted((a, b) => Number(b.mine) - Number(a.mine) || (a.since < b.since ? -1 : 1)).slice(0, MAX_WAITING),
    cost: facts?.countedRuns ? { costUsd: facts.usage.costUsd, partial: facts.usage.costPartial, countedRuns: facts.countedRuns, hiddenRuns: facts.hiddenRuns } : null,
  };
}
