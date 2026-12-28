import { isRunActive, type AutomationActionDef, type Id, type IsoDate, type JsonObject } from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';
import type { AutomationDef, RunStep } from './types.ts';

export const MAX_FEEDBACK_STARTS = 5;
const START_LIMIT_WINDOW_MS = 24 * 3600_000;
const LOOKBACK_DAYS = 7;
const LATE_COMMIT_MARGIN_MS = 2 * 60_000;
export const GUARD_REASONS = ['own_effect', 'feedback_limit', 'pr_fix'] as const;
export type GuardReason = (typeof GUARD_REASONS)[number];

export const GUARD_MESSAGES: Record<GuardReason, string> = {
  own_effect: 'This event comes from work that an automation started on the same pull request, so it does not start again',
  feedback_limit: `This automation already started ${MAX_FEEDBACK_STARTS} times for this pull request in 24 hours`,
  pr_fix: 'Automatic fixes are on for this pull request, so they handle this feedback',
};

const feedbackSchema = z.object({
  subject: z.string().min(1).max(500),
  kind: z.enum(['commit', 'comment']),
  at: z.string().nullable(),
  byAgentAccount: z.boolean(),
});

interface EarlierRun {
  id: Id;
  automationId: Id;
  status: string;
  steps: RunStep[];
  actions: AutomationActionDef[];
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
}

export function canChangeThePullRequest(actions: readonly AutomationActionDef[]): boolean {
  return actions.some((a) => a.kind === 'run_agent' || a.kind === 'run_workflow' || (a.kind === 'create_task' && !!a.startWorkflowId));
}

function stringAt(output: JsonObject | null, key: string): string | null {
  const value = output?.[key];
  return typeof value === 'string' ? value : null;
}

async function workflowsEnd(ctx: ModuleContext, orgId: Id, step: RunStep): Promise<number | null> {
  const workflows = ctx.services.optional('workflows');
  const runId = stringAt(step.output, 'workflowRunId');
  const task = step.output?.['task'];
  const taskId = task && typeof task === 'object' && !Array.isArray(task) ? stringAt(task, 'id') : null;
  if (!workflows || (!runId && !taskId)) return 0;
  const started = runId ? [await workflows.getRun(runId)] : await workflows.listRuns({ orgId, taskId: taskId!, limit: 20 });
  const ends = started.flatMap((r) => (r ? [r.finishedAt ? Date.parse(r.finishedAt) : null] : []));
  return ends.includes(null) ? null : Math.max(0, ...ends.map(Number));
}

async function agentEnd(ctx: ModuleContext, step: RunStep): Promise<number | null> {
  const runId = stringAt(step.output, 'agentRunId');
  const run = runId ? await ctx.services.optional('agents')?.getRun(runId) : null;
  if (!run) return 0;
  return isRunActive(run.status) || !run.finishedAt ? null : Date.parse(run.finishedAt);
}

async function workEnd(ctx: ModuleContext, orgId: Id, run: EarlierRun): Promise<number | null> {
  if (!run.finishedAt) return null;
  let end = Date.parse(run.finishedAt);
  for (const step of run.steps) {
    const stepEnd = step.kind === 'run_agent' ? await agentEnd(ctx, step) : await workflowsEnd(ctx, orgId, step);
    if (stepEnd === null) return null;
    end = Math.max(end, stepEnd);
  }
  return end;
}

async function earlierRuns(ctx: ModuleContext, orgId: Id, subject: string): Promise<EarlierRun[]> {
  const rows = await ctx.db<EarlierRun[]>`
    SELECT r.id, r.automation_id, r.status, r.steps, a.actions, r.started_at, r.finished_at
    FROM automation_runs r JOIN automations a ON a.id = r.automation_id
    WHERE r.org_id = ${orgId} AND r.trigger_payload #>> '{feedback,subject}' = ${subject}
      AND r.started_at > now() - make_interval(days => ${LOOKBACK_DAYS}) AND r.status <> 'blocked'
      AND coalesce(r.output->>'reason', '') NOT IN ${ctx.db(['duplicate', ...GUARD_REASONS])}
    ORDER BY r.started_at DESC LIMIT 100`;
  return rows.filter((r) => canChangeThePullRequest(r.actions));
}

export async function hasActiveWork(ctx: ModuleContext, orgId: Id, subject: string): Promise<boolean> {
  for (const run of await earlierRuns(ctx, orgId, subject)) if ((await workEnd(ctx, orgId, run)) === null) return true;
  return false;
}

export async function guardAgainstLoop(ctx: ModuleContext, automation: Pick<AutomationDef, 'id' | 'orgId' | 'actions'>, payload: JsonObject, now = Date.now()): Promise<GuardReason | null> {
  const feedback = feedbackSchema.safeParse(payload['feedback']);
  if (!feedback.success || !canChangeThePullRequest(automation.actions)) return null;
  const { subject, kind, at, byAgentAccount } = feedback.data;
  const runs = await earlierRuns(ctx, automation.orgId, subject);
  if (kind === 'commit' || byAgentAccount) {
    const parsed = at === null ? Number.NaN : Date.parse(at);
    const happenedAt = Number.isNaN(parsed) ? now : parsed;
    for (const run of runs) {
      if (happenedAt < Date.parse(run.startedAt)) continue;
      const end = await workEnd(ctx, automation.orgId, run);
      if (end === null || happenedAt <= end + LATE_COMMIT_MARGIN_MS) return 'own_effect';
    }
  }
  const recent = runs.filter((r) => r.automationId === automation.id && now - Date.parse(r.startedAt) < START_LIMIT_WINDOW_MS);
  return recent.length >= MAX_FEEDBACK_STARTS ? 'feedback_limit' : null;
}
