import type { Id } from './domain.ts';

/**
 * PLQ-414: collaboration model "shared agent, the caller pays".
 *
 * One agent is one identity (role, settings, shared memory) for the whole team. Every run is
 * paid from exactly one person's Claude account (their limits, their device), the **payer**:
 *
 * | rule               | when                                                        | payer                                |
 * |--------------------|-------------------------------------------------------------|--------------------------------------|
 * | `caller`           | chat (DM, @mention, thread reply, agent → agent chain),     | the human who sent the triggering    |
 * |                    | task "Run agent", manual run, A2A                           | message / clicked (the acting user)  |
 * | `handoff`          | an accepted "Hand off…" (PLAN §5a)                           | the executor who accepted            |
 * | `workflow`         | a workflow step                                             | the person who started the workflow  |
 * |                    |                                                             | by hand; event / schedule / webhook  |
 * |                    |                                                             | starts: the workflow's author, never |
 * |                    |                                                             | the org owner                        |
 * | `automation_owner` | an automation's agent action (schedule, webhook, event)     | the automation's owner               |
 *
 * There is never a silent fallback to someone else: when the payer has no connected account or
 * their limit is exhausted (checked up front on the server and on devices), the run fails with a
 * recognisable reason (`payerBlockReason`) and the UI offers the "Hand off…" handoff instead
 * (a workflow agent step waits, `blocked`, until it is handed off). The payer is a property of the triggering
 * message / action, independent of how conversations are structured (DM tabs, threads).
 */
export type RunPayerRule = 'caller' | 'handoff' | 'workflow' | 'automation_owner';

export interface RunPayer {
  userId: Id;
  /** display name (filled by the API; null when unknown) */
  name: string | null;
  rule: RunPayerRule;
}

export const RUN_PAYER_RULE_LABELS: Record<RunPayerRule, string> = {
  caller: 'the person who called the agent',
  handoff: 'the executor of the handoff',
  workflow: 'the person who started the workflow (started by an event or schedule: the workflow author)',
  automation_owner: 'the automation owner',
};

/** Whose account pays for a run with these fields (the one place that decides it). */
export function resolveRunPayer(run: { actingUserId: Id; executorUserId?: Id | null; context?: { workflowRunId?: unknown; automationId?: unknown } | null }): Omit<RunPayer, 'name'> {
  if (run.executorUserId && run.executorUserId !== run.actingUserId) return { userId: run.executorUserId, rule: 'handoff' };
  const c = run.context ?? {};
  if (typeof c.workflowRunId === 'string' && c.workflowRunId) return { userId: run.actingUserId, rule: 'workflow' };
  if (typeof c.automationId === 'string' && c.automationId) return { userId: run.actingUserId, rule: 'automation_owner' };
  return { userId: run.actingUserId, rule: 'caller' };
}

/**
 * Why the payer could not pay: no connected AI account, the limit is used up, or (D60, PLQ-573)
 * none of the payer's own devices could run it (no device, none came online in time, none with
 * the sandbox an unattended start needs).
 */
export type PayerBlockReason = 'no_account' | 'limit' | 'no_runner';

// the Polish alternatives match errors stored by older server versions
const LIMIT_RE = /limit użycia|rate.?limit|usage limit|used up|wyczerpan|hit your limit|limit reached/i;
const NO_ACCOUNT_RE = /has no connected .*account|nie ma połączonego konta|not logged in|niezalogowan/i;
/** every `runnerBlockedError` text (agents module) contains this phrase */
export const NO_RUNNER_MARK = 'Agents run only on the devices of the person who pays for the run';

/** Classify a run error: was it the payer's account / limit (→ offer a handoff)? */
export function payerBlockReason(error: string | null | undefined): PayerBlockReason | null {
  if (!error) return null;
  if (NO_ACCOUNT_RE.test(error)) return 'no_account';
  if (LIMIT_RE.test(error)) return 'limit';
  if (error.includes(NO_RUNNER_MARK)) return 'no_runner';
  return null;
}

/**
 * The window that stops the payer right now (5 h or 7 days used up, resetting in the future), from
 * the last known limits snapshot, checked before a server run starts so it fails fast with a
 * handoff offer instead of burning a turn on a CLI error. Null when free or unknown.
 */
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
