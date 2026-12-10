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

export type WorkflowStartKind = 'manual' | 'unattended' | 'agent';

export type LongFlowNote = 'switched_off' | 'not_in_app' | 'author_did_not_set_it' | 'author_does_not_pay' | 'agent_start';

export type LongFlowResolution = { ok: true; longFlow: WorkflowRunLongFlow | null; note: LongFlowNote | null } | { ok: false; reason: LongFlowRefusal };

export interface ResolveRunLongFlowInput {
  workflowDefault: WorkflowLongFlowDefault | null;
  start: WorkflowStartKind;
  authorId: Id | null;
  payerId: Id | null;
  starterId?: Id | null;
  starterRole?: OrgRole | null;
  via?: LongFlowRequestVia | null;
  requested?: LongFlowSettingsInput | null;
}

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

export function parseStoredSettings(raw: unknown): DecideAndReportSettings | null {
  const parsed = decideSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function parseRunLongFlow(raw: unknown): (WorkflowRunLongFlow & { planStopClaimed?: boolean }) | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = runLongFlowSchema.safeParse(raw);
  if (!parsed.success) return null;
  const claimed = (raw as Record<string, unknown>)['planStopClaimed'] === true;
  return { ...parsed.data, ...(claimed ? { planStopClaimed: true } : {}) };
}

export function stepLongFlowRequest(runId: Id, longFlow: WorkflowRunLongFlow, planStop: boolean): LongFlowRequest {
  return {
    settings: { ...longFlow.settings, planFirstAtStart: longFlow.settings.planFirstAtStart && planStop },
    enabledBy: longFlow.enabledBy,
    via: longFlow.via,
    flowId: runId,
  };
}
