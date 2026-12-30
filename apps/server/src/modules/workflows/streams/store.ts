import {
  workStreamPlanIssueSchema,
  workStreamPlanTasksSchema,
  type Id,
  type IsoDate,
  type PullRequestState,
  type WorkflowRunStatus,
  type WorkStreamLimits,
  type WorkStreamPlanIssue,
  type WorkStreamPlanTask,
  type WorkStreamReason,
  type WorkStreamStatus,
  type WorkStreamTaskState,
} from '@hive/contracts';
import { z } from 'zod';
import type { Queryable } from '../../../sdk.ts';

export interface StreamRow {
  id: Id;
  orgId: Id;
  projectId: Id;
  createdBy: Id;
  title: string;
  goal: string;
  plannerAgentId: Id;
  status: WorkStreamStatus;
  paused: boolean;
  planAttempt: number;
  planRunId: Id | null;
  planInstruction: string | null;
  planIssues: unknown;
  planVersion: number | null;
  approvedVersion: number | null;
  approvedHash: string | null;
  budgetUsd: number | null;
  maxStarts: number | null;
  maxParallel: number | null;
  starts: number;
  budgetHitAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface PlanVersion {
  version: number;
  hash: string;
  tasks: WorkStreamPlanTask[];
  authorKind: 'agent' | 'user';
  note: string | null;
  createdAt: IsoDate;
}

export interface TaskRow {
  streamId: Id;
  key: string;
  state: WorkStreamTaskState;
  attempt: number;
  branch: string | null;
  taskId: Id | null;
  runId: Id | null;
  reason: WorkStreamReason | null;
  detail: string | null;
  prRepo: string | null;
  prNumber: number | null;
  pullRequestId: Id | null;
  doneBy: Id | null;
  runStatus: WorkflowRunStatus | null;
  prState: PullRequestState | null;
}

const planIssuesSchema = z.array(workStreamPlanIssueSchema);
export const planIssuesOf = (row: Pick<StreamRow, 'planIssues'>): WorkStreamPlanIssue[] => planIssuesSchema.parse(row.planIssues);

export async function insertStream(db: Queryable, input: Pick<StreamRow, 'orgId' | 'projectId' | 'createdBy' | 'title' | 'goal' | 'plannerAgentId'>): Promise<StreamRow> {
  const [row] = await db<StreamRow[]>`
    INSERT INTO workflow_streams (org_id, project_id, created_by, title, goal, planner_agent_id)
    VALUES (${input.orgId}, ${input.projectId}, ${input.createdBy}, ${input.title}, ${input.goal}, ${input.plannerAgentId}) RETURNING *`;
  return row!;
}

export async function getStream(db: Queryable, id: Id, opts: { forUpdate?: boolean } = {}): Promise<StreamRow | null> {
  const [row] = await db<StreamRow[]>`SELECT * FROM workflow_streams WHERE id = ${id} ${opts.forUpdate ? db`FOR UPDATE` : db``}`;
  return row ?? null;
}

export async function listStreams(db: Queryable, orgId: Id, projectId: Id | null, limit: number): Promise<StreamRow[]> {
  return db<StreamRow[]>`
    SELECT * FROM workflow_streams WHERE org_id = ${orgId} ${projectId ? db`AND project_id = ${projectId}` : db``}
    ORDER BY (status IN ('done', 'cancelled')), created_at DESC LIMIT ${limit}`;
}

export async function streamsWithWork(db: Queryable): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`
    SELECT s.id FROM workflow_streams s
    WHERE s.status IN ('planning', 'running')
       OR (s.status <> 'done' AND EXISTS (SELECT 1 FROM workflow_stream_tasks t WHERE t.stream_id = s.id AND t.state IN ('started', 'in_review')))
       OR (s.status = 'cancelled' AND EXISTS (
         SELECT 1 FROM workflow_runs r WHERE r.org_id = s.org_id AND r.idempotency_key = 'stream:' || s.id || ':plan:' || s.plan_attempt AND r.status IN ('pending', 'running', 'blocked')))
    ORDER BY s.created_at`;
  return rows.map((r) => r.id);
}

export async function streamOfRun(db: Queryable, runId: Id): Promise<Id | null> {
  const [row] = await db<{ id: Id }[]>`
    SELECT id FROM workflow_streams WHERE plan_run_id = ${runId}
    UNION ALL SELECT stream_id FROM workflow_stream_tasks WHERE run_id = ${runId} LIMIT 1`;
  return row?.id ?? null;
}

export async function streamsOfPullRequest(db: Queryable, pullRequestId: Id): Promise<Id[]> {
  const rows = await db<{ streamId: Id }[]>`SELECT DISTINCT stream_id FROM workflow_stream_tasks WHERE pull_request_id = ${pullRequestId}`;
  return rows.map((r) => r.streamId);
}

export async function getPlan(db: Queryable, streamId: Id, version: number): Promise<PlanVersion | null> {
  const [row] = await db<(Omit<PlanVersion, 'tasks'> & { tasks: unknown })[]>`
    SELECT version, hash, tasks, author_kind, note, created_at FROM workflow_stream_plans WHERE stream_id = ${streamId} AND version = ${version}`;
  return row ? { ...row, tasks: workStreamPlanTasksSchema.parse(row.tasks) } : null;
}

export async function insertPlan(db: Queryable, input: { streamId: Id; hash: string; tasks: WorkStreamPlanTask[]; author: { kind: 'agent' | 'user'; id: Id }; note: string | null }): Promise<number> {
  const [row] = await db<{ version: number }[]>`
    INSERT INTO workflow_stream_plans (stream_id, version, hash, tasks, author_kind, author_id, note)
    SELECT ${input.streamId}, coalesce(max(version), 0) + 1, ${input.hash}, ${db.json(input.tasks)}, ${input.author.kind}, ${input.author.id}, ${input.note}
    FROM workflow_stream_plans WHERE stream_id = ${input.streamId} RETURNING version`;
  return row!.version;
}

export async function listTasks(db: Queryable, streamIds: Id[]): Promise<TaskRow[]> {
  if (!streamIds.length) return [];
  return db<TaskRow[]>`
    SELECT t.*, r.status AS run_status, p.state AS pr_state FROM workflow_stream_tasks t
    LEFT JOIN workflow_runs r ON r.id = t.run_id
    LEFT JOIN workflow_pull_requests p ON p.id = t.pull_request_id
    WHERE t.stream_id = ANY(${streamIds}::uuid[])`;
}

export type TaskPatch = Partial<Pick<TaskRow, 'state' | 'reason' | 'detail' | 'taskId' | 'runId' | 'prRepo' | 'prNumber' | 'pullRequestId' | 'doneBy'>>;

export async function patchTask(db: Queryable, task: Pick<TaskRow, 'streamId' | 'key' | 'state' | 'attempt'>, patch: TaskPatch): Promise<boolean> {
  const rows = await db`
    UPDATE workflow_stream_tasks SET ${db(patch)}
    WHERE stream_id = ${task.streamId} AND key = ${task.key} AND state = ${task.state} AND attempt = ${task.attempt} RETURNING key`;
  return rows.length > 0;
}

export async function addWaitingTasks(db: Queryable, streamId: Id, keys: string[]): Promise<void> {
  await db`INSERT INTO workflow_stream_tasks (stream_id, key) SELECT ${streamId}, k FROM unnest(${keys}::text[]) k ON CONFLICT DO NOTHING`;
}

export async function resetTasks(db: Queryable, streamId: Id, keys: string[]): Promise<void> {
  await db`
    UPDATE workflow_stream_tasks
    SET state = 'waiting', run_id = NULL, branch = NULL, reason = NULL, detail = NULL, pr_repo = NULL, pr_number = NULL, pull_request_id = NULL, done_by = NULL
    WHERE stream_id = ${streamId} AND key = ANY(${keys}::text[]) AND state = 'failed'`;
}

export async function removeTasksExcept(db: Queryable, streamId: Id, keys: string[]): Promise<void> {
  await db`DELETE FROM workflow_stream_tasks WHERE stream_id = ${streamId} AND key <> ALL(${keys}::text[])`;
}

export async function claimTasks(db: Queryable, stream: Pick<StreamRow, 'id'>, claims: { key: string; branch: string }[]): Promise<number> {
  let claimed = 0;
  for (const c of claims) {
    const rows = await db`
      UPDATE workflow_stream_tasks SET state = 'started', attempt = attempt + 1, branch = ${c.branch}, run_id = NULL
      WHERE stream_id = ${stream.id} AND key = ${c.key} AND state = 'waiting' RETURNING key`;
    claimed += rows.length;
  }
  await db`UPDATE workflow_streams SET starts = starts + ${claimed} WHERE id = ${stream.id}`;
  return claimed;
}

export async function setLimits(db: Queryable, id: Id, limits: WorkStreamLimits): Promise<void> {
  await db`
    UPDATE workflow_streams SET budget_usd = ${limits.budgetUsd}, max_starts = ${limits.maxStarts}, max_parallel = ${limits.maxParallel}, budget_hit_at = NULL
    WHERE id = ${id}`;
}

export const streamRunKey = (streamId: Id, rest: string): string => `stream:${streamId}:${rest}`;

export async function runIdsOfStreams(db: Queryable, streams: Pick<StreamRow, 'id' | 'orgId'>[]): Promise<Map<Id, Id[]>> {
  const out = new Map<Id, Id[]>(streams.map((s) => [s.id, []]));
  const orgId = streams[0]?.orgId;
  if (!orgId) return out;
  const rows = await db<{ streamId: Id; runId: Id }[]>`
    WITH own AS (
      SELECT split_part(idempotency_key, ':', 2) AS stream_id, id FROM workflow_runs
      WHERE org_id = ${orgId} AND idempotency_key LIKE 'stream:%' AND split_part(idempotency_key, ':', 2) = ANY(${streams.map((s) => s.id)}::text[]))
    SELECT stream_id, id AS run_id FROM own
    UNION SELECT own.stream_id, r.id FROM workflow_runs r JOIN own ON r.flow_id = own.id WHERE r.org_id = ${orgId}`;
  for (const r of rows) out.get(r.streamId)?.push(r.runId);
  return out;
}
