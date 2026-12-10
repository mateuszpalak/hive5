import type { Id } from './primitives.ts';

export type RunPayerRule = 'caller' | 'handoff' | 'workflow' | 'automation_owner';

export interface RunPayer {
  userId: Id;
  name: string | null;
  rule: RunPayerRule;
}

export const RUN_PAYER_RULE_LABELS: Record<RunPayerRule, string> = {
  caller: 'the person who called the agent',
  handoff: 'the executor of the handoff',
  workflow: 'the person who started the workflow (started by an event or schedule: the workflow author)',
  automation_owner: 'the automation owner',
};

export function resolveRunPayer(run: { actingUserId: Id; executorUserId?: Id | null; context?: { workflowRunId?: unknown; automationId?: unknown } | null }): Omit<RunPayer, 'name'> {
  if (run.executorUserId && run.executorUserId !== run.actingUserId) return { userId: run.executorUserId, rule: 'handoff' };
  const c = run.context ?? {};
  if (typeof c.workflowRunId === 'string' && c.workflowRunId) return { userId: run.actingUserId, rule: 'workflow' };
  if (typeof c.automationId === 'string' && c.automationId) return { userId: run.actingUserId, rule: 'automation_owner' };
  return { userId: run.actingUserId, rule: 'caller' };
}

export type PayerBlockReason = 'no_account' | 'limit' | 'no_runner';

const LIMIT_RE = /limit użycia|rate.?limit|usage limit|used up|wyczerpan|hit your limit|limit reached/i;
const NO_ACCOUNT_RE = /has no connected .*account|nie ma połączonego konta|not logged in|niezalogowan/i;
export const NO_RUNNER_MARK = 'Agents run only on the devices of the person who pays for the run';

export function payerBlockReason(error: string | null | undefined): PayerBlockReason | null {
  if (!error) return null;
  if (NO_ACCOUNT_RE.test(error)) return 'no_account';
  if (LIMIT_RE.test(error)) return 'limit';
  if (error.includes(NO_RUNNER_MARK)) return 'no_runner';
  return null;
}

export function exhaustedLimitWindow(
  limits: { windows: { id: string; label: string; usedPercent: number | null; resetsAt: string | null }[] } | null | undefined,
  now: Date = new Date(),
): { id: string; label: string; resetsAt: string } | null {
  for (const w of limits?.windows ?? []) {
    if (w.id !== 'five_hour' && w.id !== 'seven_day') continue;
    if (typeof w.usedPercent !== 'number' || w.usedPercent < 100 || !w.resetsAt) continue;
    if (new Date(w.resetsAt).getTime() > now.getTime()) return { id: w.id, label: w.label, resetsAt: w.resetsAt };
  }
  return null;
}
