import type { Id, IsoDate, PrFixAttemptState, PrFixFeedbackKind, PrFixFeedbackState, PrFixState, WindowTally } from '@hive/contracts';
import type { Db } from '../../../sdk.ts';
import type { NewFeedback, PullRef } from './feedback.ts';

export const FINAL_STATES = ['stopped', 'closed'] as const satisfies readonly PrFixState[];

export interface FixRow {
  id: Id;
  orgId: Id;
  projectId: Id;
  subject: string;
  repo: string;
  prNumber: number;
  prUrl: string;
  branch: string;
  baseBranch: string;
  state: PrFixState;
  reason: string | null;
  originRunId: Id;
  agentId: Id;
  payerId: Id;
  taskId: Id | null;
  workflowRunId: Id | null;
  maxAttempts: number;
  attemptsUsed: number;
  knownHead: string;
  heads: string[];
  limitWindows: Record<string, WindowTally>;
  deferrals: number;
  wakeAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface AttemptRow {
  id: Id;
  fixId: Id;
  number: number;
  state: PrFixAttemptState;
  runId: Id | null;
  headBefore: string;
  headAfter: string | null;
  otherHeads: string[];
  feedbackIds: Id[];
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
}

export interface FeedbackRow {
  id: Id;
  fixId: Id;
  key: string;
  kind: PrFixFeedbackKind;
  state: PrFixFeedbackState;
  label: string;
  url: string | null;
  reviewId: number | null;
  head: string;
  reason: string | null;
  saidByAgent: boolean;
}

export interface SwitchRow {
  projectId: Id;
  userId: Id;
  maxAttempts: number;
  enabledAt: IsoDate;
}

const FEEDBACK_COLS = 'id, fix_id, key, kind, state, label, url, review_id::float8 AS review_id, head, reason, said_by_agent';
const soon = (ms: number) => new Date(Date.now() + ms);

export type FixStore = ReturnType<typeof createFixStore>;

export function createFixStore(db: Db) {
  async function current(orgId: Id, subject: string): Promise<FixRow | null> {
    const [row] = await db<FixRow[]>`SELECT * FROM automation_pr_fixes WHERE org_id = ${orgId} AND subject = ${subject} AND state NOT IN ${db(FINAL_STATES)}`;
    return row ?? null;
  }

  return {
    current,

    async get(id: Id): Promise<FixRow | null> {
      const [row] = await db<FixRow[]>`SELECT * FROM automation_pr_fixes WHERE id = ${id}`;
      return row ?? null;
    },

    async byRun(runId: Id): Promise<FixRow | null> {
      const [row] = await db<FixRow[]>`SELECT f.* FROM automation_pr_fixes f JOIN automation_pr_fix_attempts a ON a.fix_id = f.id WHERE a.run_id = ${runId}`;
      return row ?? null;
    },

    async list(orgId: Id, by: { taskId: Id } | { runId: Id } | { workflowRunId: Id }): Promise<FixRow[]> {
      const where =
        'taskId' in by
          ? db`task_id = ${by.taskId}`
          : 'workflowRunId' in by
            ? db`workflow_run_id = ${by.workflowRunId}`
            : db`(origin_run_id = ${by.runId} OR id IN (SELECT fix_id FROM automation_pr_fix_attempts WHERE run_id = ${by.runId}))`;
      return db<FixRow[]>`SELECT * FROM automation_pr_fixes WHERE org_id = ${orgId} AND ${where} ORDER BY created_at DESC LIMIT 20`;
    },

    async waitingFor(orgId: Id, payerId: Id, projectId: Id | null): Promise<FixRow[]> {
      return db<FixRow[]>`
        SELECT * FROM automation_pr_fixes WHERE org_id = ${orgId} AND payer_id = ${payerId} AND state = 'needs_person'
        ${projectId ? db`AND project_id = ${projectId}` : db``} ORDER BY updated_at DESC LIMIT 20`;
    },

    async due(now: Date): Promise<Id[]> {
      return (await db<{ id: Id }[]>`SELECT id FROM automation_pr_fixes WHERE wake_at <= ${now} ORDER BY wake_at LIMIT 50`).map((r) => r.id);
    },

    async attempts(fixIds: Id[]): Promise<AttemptRow[]> {
      return fixIds.length ? db<AttemptRow[]>`SELECT * FROM automation_pr_fix_attempts WHERE fix_id = ANY(${fixIds}::uuid[]) ORDER BY number` : [];
    },

    async runningAttempt(fixId: Id): Promise<AttemptRow | null> {
      const [row] = await db<AttemptRow[]>`SELECT * FROM automation_pr_fix_attempts WHERE fix_id = ${fixId} AND state = 'running'`;
      return row ?? null;
    },

    async feedback(fixIds: Id[]): Promise<FeedbackRow[]> {
      return fixIds.length ? db<FeedbackRow[]>`SELECT ${db.unsafe(FEEDBACK_COLS)} FROM automation_pr_fix_feedback WHERE fix_id = ANY(${fixIds}::uuid[]) ORDER BY created_at, id` : [];
    },

    async knows(orgId: Id, subject: string, originRunId: Id): Promise<boolean> {
      const rows = await db`SELECT 1 FROM automation_pr_fixes WHERE org_id = ${orgId} AND subject = ${subject} AND origin_run_id = ${originRunId}`;
      return rows.length > 0;
    },

    async create(input: {
      orgId: Id;
      projectId: Id;
      pull: PullRef;
      originRunId: Id;
      agentId: Id;
      payerId: Id;
      taskId: Id | null;
      workflowRunId: Id | null;
      maxAttempts: number;
    }): Promise<FixRow | null> {
      const { pull } = input;
      await db`
        INSERT INTO automation_pr_fixes (org_id, project_id, subject, repo, pr_number, pr_url, branch, base_branch, origin_run_id, agent_id, payer_id, task_id, workflow_run_id, max_attempts, known_head, heads)
        VALUES (${input.orgId}, ${input.projectId}, ${pull.subject}, ${pull.repo}, ${pull.number}, ${pull.url}, ${pull.branch}, ${pull.base}, ${input.originRunId}, ${input.agentId}, ${input.payerId},
                ${input.taskId}, ${input.workflowRunId}, ${input.maxAttempts}, ${pull.headSha}, ${[pull.headSha]}::text[])
        ON CONFLICT DO NOTHING`;
      return current(input.orgId, pull.subject);
    },

    async addFeedback(fix: Pick<FixRow, 'id' | 'orgId'>, feedback: NewFeedback, head: string): Promise<boolean> {
      const rows = await db`
        INSERT INTO automation_pr_fix_feedback (org_id, fix_id, key, kind, label, url, review_id, head)
        VALUES (${fix.orgId}, ${fix.id}, ${feedback.key}, ${feedback.kind}, ${feedback.label}, ${feedback.url}, ${feedback.reviewId}, ${head})
        ON CONFLICT (fix_id, key) DO UPDATE SET state = 'open', reason = NULL, said_by_agent = false, label = EXCLUDED.label, url = EXCLUDED.url, head = EXCLUDED.head, updated_at = now()
          WHERE automation_pr_fix_feedback.head <> EXCLUDED.head
        RETURNING id`;
      return rows.length > 0;
    },

    async setFeedback(ids: Id[], to: { state: PrFixFeedbackState; reason?: string | null; saidByAgent?: boolean }): Promise<void> {
      if (!ids.length) return;
      await db`
        UPDATE automation_pr_fix_feedback SET state = ${to.state}, reason = ${to.reason ?? null}, said_by_agent = ${to.saidByAgent ?? false}, updated_at = now()
        WHERE id = ANY(${ids}::uuid[])`;
    },

    async move(id: Id, from: readonly PrFixState[], to: { state: PrFixState; reason?: string | null; wakeInMs?: number | null }): Promise<boolean> {
      const rows = await db`
        UPDATE automation_pr_fixes SET state = ${to.state}, reason = ${to.reason ?? null}, wake_at = ${typeof to.wakeInMs === 'number' ? soon(to.wakeInMs) : null}, deferrals = 0, updated_at = now()
        WHERE id = ${id} AND state IN ${db(from)} RETURNING id`;
      return rows.length > 0;
    },

    async wakeIn(id: Id, ms: number, opts: { counts: boolean }): Promise<number> {
      const [row] = await db<{ deferrals: number }[]>`
        UPDATE automation_pr_fixes SET wake_at = ${soon(ms)}, deferrals = deferrals + ${opts.counts ? 1 : 0} WHERE id = ${id} RETURNING deferrals`;
      return row?.deferrals ?? 0;
    },

    async saveWindows(id: Id, windows: Record<string, WindowTally>): Promise<void> {
      await db`UPDATE automation_pr_fixes SET limit_windows = ${db.json(windows as never)} WHERE id = ${id}`;
    },

    ...attemptStore(db),
    ...switchStore(db),
  };
}

function attemptStore(db: Db) {
  return {
    async claimAttempt(id: Id, head: string, wakeInMs: number): Promise<AttemptRow | null> {
      return db.begin(async (tx) => {
        const [fix] = await tx<{ orgId: Id; attemptsUsed: number }[]>`
          UPDATE automation_pr_fixes SET state = 'fixing', reason = NULL, attempts_used = attempts_used + 1, deferrals = 0, wake_at = ${soon(wakeInMs)}, updated_at = now()
          WHERE id = ${id} AND state = 'waiting' AND known_head = ${head} AND attempts_used < max_attempts
          RETURNING org_id, attempts_used`;
        if (!fix) return null;
        const [attempt] = await tx<AttemptRow[]>`
          INSERT INTO automation_pr_fix_attempts (org_id, fix_id, number, head_before) VALUES (${fix.orgId}, ${id}, ${fix.attemptsUsed}, ${head}) RETURNING *`;
        return attempt ?? null;
      });
    },

    async setAttemptRun(attemptId: Id, runId: Id, feedbackIds: Id[]): Promise<void> {
      await db`UPDATE automation_pr_fix_attempts SET run_id = ${runId}, feedback_ids = ${feedbackIds}::uuid[] WHERE id = ${attemptId}`;
    },

    async noteHead(fixId: Id, head: string): Promise<void> {
      await db`
        UPDATE automation_pr_fix_attempts SET other_heads = other_heads || ${head}::text
        WHERE fix_id = ${fixId} AND state = 'running' AND head_before <> ${head} AND NOT (${head} = ANY(other_heads))`;
    },

    async finishAttempt(attempt: Pick<AttemptRow, 'id' | 'fixId'>, to: { state: Exclude<PrFixAttemptState, 'running'>; headAfter?: string | null }): Promise<boolean> {
      return db.begin(async (tx) => {
        const rows = await tx`
          UPDATE automation_pr_fix_attempts SET state = ${to.state}, head_after = ${to.headAfter ?? null}, finished_at = now()
          WHERE id = ${attempt.id} AND state = 'running' RETURNING id`;
        if (!rows.length) return false;
        if (to.state === 'pushed' && to.headAfter) {
          await tx`UPDATE automation_pr_fixes SET known_head = ${to.headAfter}, heads = heads || ${to.headAfter}::text WHERE id = ${attempt.fixId}`;
        }
        return true;
      });
    },
  };
}

function switchStore(db: Db) {
  return {
    async switchOf(projectId: Id, userId: Id): Promise<SwitchRow | null> {
      const [row] = await db<SwitchRow[]>`SELECT project_id, user_id, max_attempts, enabled_at FROM automation_pr_fix_switches WHERE project_id = ${projectId} AND user_id = ${userId}`;
      return row ?? null;
    },

    async anySwitch(orgId: Id): Promise<boolean> {
      return (await db`SELECT 1 FROM automation_pr_fix_switches WHERE org_id = ${orgId} LIMIT 1`).length > 0;
    },

    async switches(projectId: Id): Promise<SwitchRow[]> {
      return db<SwitchRow[]>`SELECT project_id, user_id, max_attempts, enabled_at FROM automation_pr_fix_switches WHERE project_id = ${projectId} ORDER BY enabled_at`;
    },

    async switchOn(input: { orgId: Id; projectId: Id; userId: Id; maxAttempts: number }): Promise<void> {
      await db`
        INSERT INTO automation_pr_fix_switches (org_id, project_id, user_id, max_attempts) VALUES (${input.orgId}, ${input.projectId}, ${input.userId}, ${input.maxAttempts})
        ON CONFLICT (project_id, user_id) DO UPDATE SET max_attempts = EXCLUDED.max_attempts`;
    },

    async switchOff(projectId: Id, userId: Id): Promise<Id[]> {
      await db`DELETE FROM automation_pr_fix_switches WHERE project_id = ${projectId} AND user_id = ${userId}`;
      return (await db<{ id: Id }[]>`SELECT id FROM automation_pr_fixes WHERE project_id = ${projectId} AND payer_id = ${userId} AND state NOT IN ${db([...FINAL_STATES, 'needs_person'])}`).map(
        (r) => r.id,
      );
    },
  };
}
