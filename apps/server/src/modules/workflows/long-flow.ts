import {
  canEnableDecideAndReport,
  flowBudgetSchema,
  longFlowSettingsSchema,
  TOOL_APPROVAL_POLICIES,
  type DecideAndReportSettings,
  type Id,
  type LongFlowRefusal,
  type LongFlowRequest,
  type LongFlowRequestVia,
  type LongFlowSettingsInput,
  type OrgRole,
  type WorkflowLongFlowDefault,
  type WorkflowRunLongFlow,
} from '@hive/contracts';
import { z } from 'zod';

/**
 * PLQ-561 (D57) part 5: "Decide and report" per workflow (pure rules, unit tested in
 * `long-flow.test.ts`).
 *
 * A workflow definition may carry a default (`WorkflowLongFlowDefault`, set by the author or an
 * admin in an app session). When a run starts, `resolveRunLongFlow` fixes the mode of that run
 * (`WorkflowRunLongFlow`, stored on `workflow_runs.long_flow`); each agent step then hands it to
 * its agent run as a `LongFlowRequest` with `flowId` = the workflow run id, and the agents module
 * checks it again (`canEnableDecideAndReport`: the payer or an admin, never an agent or a token).
 */

/** How the run starts, as far as the mode is concerned. */
export type WorkflowStartKind = 'manual' | 'unattended' | 'agent';

/** Why a run does not use the workflow's default (shown in the run's first step log). */
export type LongFlowNote = 'switched_off' | 'not_in_app' | 'author_did_not_set_it' | 'author_does_not_pay' | 'agent_start';

export type LongFlowResolution = { ok: true; longFlow: WorkflowRunLongFlow | null; note: LongFlowNote | null } | { ok: false; reason: LongFlowRefusal };

export interface ResolveRunLongFlowInput {
  workflowDefault: WorkflowLongFlowDefault | null;
  start: WorkflowStartKind;
  /** the author of the workflow (`workflows.created_by`) */
  authorId: Id | null;
  /** whose account the run uses (the workflow run's acting user, D9) */
  payerId: Id | null;
  /** manual starts: the person, their client and their org role */
  starterId?: Id | null;
  starterRole?: OrgRole | null;
  via?: LongFlowRequestVia | null;
  /** manual starts: the person's choice for this run (absent: the workflow's default) */
  requested?: LongFlowSettingsInput | null;
}

/**
 * The mode a new workflow run uses:
 * - started by an agent: never (agents cannot switch it on, D57);
 * - event / schedule / webhook: the workflow's default only when the author set it and the author
 *   pays (D9); whatever a caller requests is ignored;
 * - by hand: the person's choice (`ask` always allowed; on only in the app and only as the payer
 *   or an admin, which is refused with the reason), else the workflow's default when the person
 *   starts in the app (an API token never switches it on, so the run asks).
 */
export function resolveRunLongFlow(input: ResolveRunLongFlowInput): LongFlowResolution {
  const def = input.workflowDefault;
  if (input.start === 'agent') return { ok: true, longFlow: null, note: def ? 'agent_start' : null };
  if (input.start === 'unattended') {
    if (!def) return { ok: true, longFlow: null, note: null };
    if (!input.authorId || def.setBy !== input.authorId) return { ok: true, longFlow: null, note: 'author_did_not_set_it' };
    if (input.payerId !== input.authorId) return { ok: true, longFlow: null, note: 'author_does_not_pay' };
    return { ok: true, longFlow: { settings: def.settings, enabledBy: input.authorId, via: 'app', source: 'workflow_default' }, note: null };
  }
  const starterId = input.starterId ?? null;
  const via = input.via ?? 'api';
  if (input.requested) {
    const parsed = longFlowSettingsSchema.safeParse(input.requested);
    if (!parsed.success || parsed.data.mode === 'ask') return { ok: true, longFlow: null, note: def ? 'switched_off' : null };
    if (!starterId || !input.payerId) return { ok: false, reason: 'not_payer_or_admin' };
    const verdict = canEnableDecideAndReport({ enabledBy: starterId, via, payerId: input.payerId, role: input.starterRole ?? null });
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    return { ok: true, longFlow: { settings: parsed.data, enabledBy: starterId, via, source: 'start' }, note: null };
  }
  if (!def) return { ok: true, longFlow: null, note: null };
  if (!starterId || !input.payerId) return { ok: true, longFlow: null, note: 'not_in_app' };
  const verdict = canEnableDecideAndReport({ enabledBy: starterId, via, payerId: input.payerId, role: input.starterRole ?? null });
  if (!verdict.ok) return { ok: true, longFlow: null, note: 'not_in_app' };
  return { ok: true, longFlow: { settings: def.settings, enabledBy: starterId, via, source: 'workflow_default' }, note: null };
}

export function describeLongFlowNote(note: LongFlowNote): string {
  switch (note) {
    case 'switched_off':
      return 'The person who started the run switched "Decide and report" off for this run';
    case 'not_in_app':
      return 'The workflow has "Decide and report" on, but this start did not come from the app (e.g. an API token), so the run asks';
    case 'author_did_not_set_it':
      return 'The workflow has "Decide and report" on, but its author did not set it, so an automatic start asks (D57)';
    case 'author_does_not_pay':
      return 'The workflow has "Decide and report" on, but this start does not use its author\'s account, so it asks (D57)';
    case 'agent_start':
      return 'An agent started the run: "Decide and report" stays off (agents never switch it on)';
  }
}

// ---- stored shapes ---------------------------------------------------------------------------

const decideSettingsSchema = z.object({
  mode: z.literal('decide_and_report'),
  budget: flowBudgetSchema,
  toolApprovalPolicy: z.enum(TOOL_APPROVAL_POLICIES),
  planFirstAtStart: z.boolean(),
  resumeAfterReset: z.boolean().default(false),
});

const runLongFlowSchema = z.object({
  settings: decideSettingsSchema,
  enabledBy: z.string().uuid(),
  via: z.enum(['app', 'api', 'agent']),
  source: z.enum(['workflow_default', 'start']),
});

/** a stored default (`workflows.long_flow`) as settings; anything unreadable reads as off */
export function parseStoredSettings(raw: unknown): DecideAndReportSettings | null {
  const parsed = decideSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** a stored run mode (`workflow_runs.long_flow`); anything unreadable reads as `ask` */
export function parseRunLongFlow(raw: unknown): (WorkflowRunLongFlow & { planStopClaimed?: boolean }) | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = runLongFlowSchema.safeParse(raw);
  if (!parsed.success) return null;
  const claimed = (raw as Record<string, unknown>)['planStopClaimed'] === true;
  return { ...parsed.data, ...(claimed ? { planStopClaimed: true } : {}) };
}

/**
 * The request an agent step's run gets. `planStop`: this run is the flow's first agent run, so it
 * may plan first ("one stop at the start", D57 answer a); every later run of the flow does not.
 */
export function stepLongFlowRequest(runId: Id, longFlow: WorkflowRunLongFlow, planStop: boolean): LongFlowRequest {
  return {
    settings: { ...longFlow.settings, planFirstAtStart: longFlow.settings.planFirstAtStart && planStop },
    enabledBy: longFlow.enabledBy,
    via: longFlow.via,
    flowId: runId,
  };
}
