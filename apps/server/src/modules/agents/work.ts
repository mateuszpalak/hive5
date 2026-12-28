import {
  ACTIVE_RUN_STATUSES,
  payerBlockReason,
  type AgentRunContext,
  type AgentWorkItem,
  type AgentWorkReason,
  type AgentWorkResponse,
  type AgentWorkSource,
  type AgentWorkState,
  type Id,
  type IsoDate,
  type LimitPauseReason,
  type RunRunnerWaitReason,
  type RunStatus,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { withPayers } from './repo.ts';
import { runStatusLiterals } from './status.ts';

const FAILURE_SHOWN_FOR = '24 hours';
const MAX_ACTIVE = 500;
const MAX_FAILED = 100;
const TITLE_CHARS = 160;

interface WorkRow {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  executorUserId: Id | null;
  status: RunStatus;
  context: AgentRunContext;
  prompt: string;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  runnerWaitReason: RunRunnerWaitReason | null;
  approverId: Id | null;
  planDeciderId: Id | null;
  pauseReason: LimitPauseReason | null;
  resumeAt: IsoDate | null;
}

const workColumns = (db: Queryable) => db`
  r.id, r.agent_id, r.org_id, r.acting_user_id, r.executor_user_id, r.status, left(r.prompt, 1000) AS prompt, left(r.error, 2000) AS error,
  jsonb_strip_nulls(jsonb_build_object('channelId', r.context -> 'channelId', 'taskId', r.context -> 'taskId', 'workflowRunId', r.context -> 'workflowRunId',
    'automationId', r.context -> 'automationId', 'runTitle', r.context -> 'runTitle')) AS context,
  r.started_at, r.finished_at, r.runner_wait_reason`;

function activeWork(db: Queryable, orgId: Id): Promise<WorkRow[]> {
  return db<WorkRow[]>`
    SELECT ${workColumns(db)}, ap.acting_user_id AS approver_id, pl.acting_user_id AS plan_decider_id, pa.reason AS pause_reason, pa.resume_at
    FROM agent_runs r
    JOIN agents a ON a.id = r.agent_id AND a.archived_at IS NULL
    LEFT JOIN LATERAL (SELECT acting_user_id FROM agent_approvals WHERE run_id = r.id AND status = 'pending' ORDER BY created_at LIMIT 1) ap ON r.status = 'blocked'
    LEFT JOIN agent_run_plans pl ON pl.run_id = r.id AND pl.status = 'pending' AND r.status = 'blocked'
    LEFT JOIN agent_run_pauses pa ON pa.run_id = r.id AND pa.status IN ('pending', 'scheduled') AND r.status = 'blocked'
    WHERE r.org_id = ${orgId} AND r.status IN (${runStatusLiterals(db, ACTIVE_RUN_STATUSES)}) AND NOT (r.context ? 'ownerCommand')
    ORDER BY r.started_at LIMIT ${MAX_ACTIVE}`;
}

function unseenFailures(db: Queryable, orgId: Id, viewerId: Id): Promise<WorkRow[]> {
  return db<WorkRow[]>`
    SELECT ${workColumns(db)}, NULL::uuid AS approver_id, NULL::uuid AS plan_decider_id, NULL AS pause_reason, NULL::timestamptz AS resume_at
    FROM agent_runs r
    JOIN agents a ON a.id = r.agent_id AND a.archived_at IS NULL
    LEFT JOIN agent_seen s ON s.agent_id = r.agent_id AND s.user_id = ${viewerId}
    WHERE r.org_id = ${orgId} AND r.status = 'failed' AND r.finished_at > now() - ${FAILURE_SHOWN_FOR}::interval
      AND (s.seen_at IS NULL OR s.seen_at < r.finished_at)
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs n
        WHERE n.agent_id = r.agent_id AND n.acting_user_id = r.acting_user_id AND n.started_at > r.started_at AND NOT (n.context ? 'ownerCommand'))
    ORDER BY r.finished_at DESC LIMIT ${MAX_FAILED}`;
}

function failureReason(error: string | null): AgentWorkReason {
  const blocked = payerBlockReason(error);
  if (blocked === null) return 'failed';
  return blocked === 'no_runner' ? 'no_device' : blocked;
}

function stateOf(row: WorkRow): { state: AgentWorkState; reason: AgentWorkReason | null } {
  switch (row.status) {
    case 'waiting_for_runner':
      return row.runnerWaitReason === 'busy' ? { state: 'working', reason: 'queued' } : { state: 'stuck', reason: 'no_device' };
    case 'blocked':
      if (row.pauseReason) return { state: 'stuck', reason: row.pauseReason };
      return { state: 'waiting', reason: row.approverId ? 'approval' : row.planDeciderId ? 'plan' : 'question' };
    case 'failed':
      return { state: 'stuck', reason: failureReason(row.error) };
    case 'queued':
      return { state: 'working', reason: 'queued' };
    case 'running':
    case 'succeeded':
    case 'cancelled':
      return { state: 'working', reason: null };
  }
}

const VISIBLE_FROM_STATUS: ReadonlySet<AgentWorkReason> = new Set(['queued', 'no_device', 'failed']);

function sharedReason(row: WorkRow, reason: AgentWorkReason | null): AgentWorkReason | null {
  if (row.status === 'failed') return 'failed';
  return reason !== null && VISIBLE_FROM_STATUS.has(reason) ? reason : null;
}

function sourceOf({ context }: WorkRow): AgentWorkSource {
  if (context.workflowRunId) return 'workflow';
  if (context.automationId) return 'automation';
  if (context.taskId) return 'task';
  return context.channelId ? 'chat' : 'direct';
}

export function titleOf({ context, prompt }: Pick<WorkRow, 'context' | 'prompt'>): string | null {
  const named = typeof context.runTitle === 'string' ? context.runTitle : '';
  const text = (named.trim() || prompt).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, TITLE_CHARS) : null;
}

export function registerWorkRoutes(ctx: ModuleContext): void {
  const { app, auth, db } = ctx;
  const access = createRunAccess(ctx);

  app.get('/work', { preHandler: auth.requireOrgRole('member') }, async (req) => {
    const org = auth.org(req);
    const viewerId = auth.user(req).id;
    const [active, failed] = await Promise.all([activeWork(db, org.id), unseenFailures(db, org.id, viewerId)]);
    const seen = await access.levelsWithoutPrivilege(viewerId, [...active, ...failed]);
    const levels = new Map(seen.map(({ run, level }) => [run.id, level]));
    const rows = await withPayers(
      db,
      seen.map(({ run }) => run),
    );
    return {
      work: rows.map((row): AgentWorkItem => {
        const { state, reason } = stateOf(row);
        const readable = levels.get(row.id) === 'content';
        return {
          runId: row.id,
          agentId: row.agentId,
          state,
          reason: readable ? reason : sharedReason(row, reason),
          source: sourceOf(row),
          title: readable ? titleOf(row) : null,
          waitsForMe: state === 'waiting' && (row.approverId ?? row.planDeciderId ?? row.actingUserId) === viewerId,
          startedAt: row.startedAt,
          finishedAt: row.finishedAt,
          resumeAt: readable ? row.resumeAt : null,
          payer: row.payer,
        };
      }),
    } satisfies AgentWorkResponse;
  });
}
