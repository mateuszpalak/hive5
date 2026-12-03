import { z } from 'zod';
import { CHOICE_KEYS, MAX_CHOICE_OPTIONS } from './choices.ts';
import { roleAtLeast, type Id, type IsoDate, type OrgRole } from './domain.ts';

/**
 * PLQ-561 (D57): "Decide and report" for very long flows.
 *
 * A run (later also a workflow, PLQ-561 PR 5) can work in one of two decision modes:
 * - `ask` (default, everywhere): an agent's own question (`request_decision`, `ask_choices`, the
 *   advisory workflow node `decision`) waits for a person, as before;
 * - `decide_and_report`: the agent picks the option it marked as recommended, gives a reason and
 *   keeps working. Each such pick is an **agent decision** (`agent_run_decisions`) with the
 *   options, the reason and a checkpoint, reported to people (Inbox, the run page), who may change
 *   it on a click ("Change to…", paid by the person who clicks, D9).
 *
 * The mode only answers questions the agent asked itself about *how* to do the work, within the
 * permissions the run already has. It never approves anything (D5): workflow gates (D7), tool
 * approvals and stop rules (D17, D32, D33), plan approval (D35), result acceptance and commit / PR
 * (D28), the payer (D9), DM privacy (D11) and lessons (D16) stay human decisions. An agent never
 * approves its own plan; with "plan first" the plan is one hard human stop at the start.
 *
 * Switching it on (per run): the person who starts the run (the payer) or an org admin, in an app
 * session. Never an agent tool, never a personal API token (like D28, D35). A flow budget is
 * required. Options, reasons and context are **agent output**: bounded, shown as data, never
 * treated as instructions.
 */

// ---- decision mode and long-flow settings ---------------------------------------------------

export const DECISION_MODES = ['ask', 'decide_and_report'] as const;
export type DecisionMode = (typeof DECISION_MODES)[number];

/**
 * What a tool approval does in a decide-and-report run (chosen when switching the mode on):
 * - `wait`: it waits for a person, as in every other run (default);
 * - `refuse_after_15m`: after 15 minutes without an answer it is refused and the agent looks for
 *   another way; the refusal is reported with "Approve and finish". Stop rules (D33) always wait.
 * (Behaviour lands in PLQ-561 PR 8; the option is part of the settings from the start.)
 */
export const TOOL_APPROVAL_POLICIES = ['wait', 'refuse_after_15m'] as const;
export type ToolApprovalPolicy = (typeof TOOL_APPROVAL_POLICIES)[number];
export const DEFAULT_TOOL_APPROVAL_POLICY: ToolApprovalPolicy = 'wait';
/** `refuse_after_15m`: how long an unanswered tool approval waits before it is refused */
export const TOOL_APPROVAL_REFUSE_AFTER_MS = 15 * 60_000;

/**
 * The flow budget: when one limit is reached the flow parks (like the 95 % pause, D19) and waits
 * for the payer or an admin ("Continue (+N)" / "End"). The 95 % pause stays as it is.
 * - `maxUnreviewedDecisions`: agent decisions nobody has looked at yet (`decided`)
 * - `maxRuns`: agent runs in the flow (revisions included)
 * - `maxWindowSharePercent`: share of the payer's 5-hour window used since the flow started,
 *   per provider (D40), summed over the windows the flow spans (so it may exceed 100)
 * - `maxDurationHours`: wall time since the flow started (at most 7 days)
 */
export const FLOW_BUDGET_BOUNDS = {
  maxUnreviewedDecisions: { min: 1, max: 200 },
  maxRuns: { min: 1, max: 500 },
  maxWindowSharePercent: { min: 1, max: 500 },
  maxDurationHours: { min: 1, max: 7 * 24 },
} as const;

/** D57 defaults (owner decision 2026-12-03): 20 decisions, 50 runs, 60 % of the window, 24 h */
export const DEFAULT_FLOW_BUDGET = {
  maxUnreviewedDecisions: 20,
  maxRuns: 50,
  maxWindowSharePercent: 60,
  maxDurationHours: 24,
} as const satisfies FlowBudget;

const bounded = (b: { min: number; max: number }) => z.number().int().min(b.min).max(b.max);

/** Every limit is required: switching the mode on without a budget is refused (the UI pre-fills `DEFAULT_FLOW_BUDGET`). */
export const flowBudgetSchema = z.strictObject({
  maxUnreviewedDecisions: bounded(FLOW_BUDGET_BOUNDS.maxUnreviewedDecisions),
  maxRuns: bounded(FLOW_BUDGET_BOUNDS.maxRuns),
  maxWindowSharePercent: bounded(FLOW_BUDGET_BOUNDS.maxWindowSharePercent),
  maxDurationHours: bounded(FLOW_BUDGET_BOUNDS.maxDurationHours),
});
export type FlowBudget = z.infer<typeof flowBudgetSchema>;

/**
 * The run-level "long flow" settings, as sent when starting a run (`longFlow` in the start body).
 * `{ mode: 'ask' }` is the default and also how a person switches a workflow's default off for their
 * own run (switching off is always allowed).
 *
 * `planFirstAtStart` (D57 answer a): "Plan first (one approval at the start), then no stops?".
 * The form must ask, so it is required. `true` makes the run plan first; `false` does not switch
 * off a conversation's or agent's "Plan first" default (D35: a run cannot switch a default off).
 */
export const longFlowSettingsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('ask') }),
  z.strictObject({
    mode: z.literal('decide_and_report'),
    budget: flowBudgetSchema,
    toolApprovalPolicy: z.enum(TOOL_APPROVAL_POLICIES).default(DEFAULT_TOOL_APPROVAL_POLICY),
    planFirstAtStart: z.boolean(),
    /**
     * PLQ-561 PR 7 (D57, proposal 3.7 C): "Resume after reset" chosen up front. When the 95 % pause
     * (D19) stops a run of this flow, it is scheduled to resume after the window resets instead of
     * waiting for a click. Off by default; restarts still wait for "Continue" (D31).
     */
    resumeAfterReset: z.boolean().default(false),
  }),
]);
export type LongFlowSettings = z.infer<typeof longFlowSettingsSchema>;
export type LongFlowSettingsInput = z.input<typeof longFlowSettingsSchema>;
export type DecideAndReportSettings = Extract<LongFlowSettings, { mode: 'decide_and_report' }>;

/** The stored settings of a decide-and-report run (`agent_run_long_flow`). */
export interface RunLongFlow {
  runId: Id;
  orgId: Id;
  /** the flow the run belongs to: the run itself for a single run, the workflow run for workflow steps */
  flowId: Id;
  mode: 'decide_and_report';
  budget: FlowBudget;
  toolApprovalPolicy: ToolApprovalPolicy;
  planFirstAtStart: boolean;
  /** PLQ-561 PR 7: a 95 % pause of the run resumes by itself after the window resets (chosen up front) */
  resumeAfterReset: boolean;
  /** the person who switched the mode on (the payer or an admin); null when that user was deleted */
  enabledBy: Id | null;
  createdAt: IsoDate;
}

/** How the request to switch the mode on reached the server. */
export type LongFlowRequestVia = 'app' | 'api' | 'agent';

/**
 * A server-side request to start a run in decide-and-report mode (`RunAgentOptions.longFlow`).
 * Built only by routes from the authenticated person (`via` from the session's client), never from
 * the run context and never by an agent tool.
 */
export interface LongFlowRequest {
  settings: LongFlowSettings;
  /** the person switching it on */
  enabledBy: Id;
  via: LongFlowRequestVia;
  /** the flow to join (a workflow run id); default: the new run itself */
  flowId?: Id;
}

export type LongFlowRefusal = 'api_token' | 'agent' | 'not_payer_or_admin';

/**
 * Who may switch "Decide and report" on for a run: the payer of the run or an org admin, in an
 * app session. An agent (tool, agent-started run) or a personal API token never may.
 * Switching it off (`mode: 'ask'`) is always allowed and never reaches this check.
 */
export function canEnableDecideAndReport(input: { enabledBy: Id; via: LongFlowRequestVia; payerId: Id; role: OrgRole | null }): { ok: true } | { ok: false; reason: LongFlowRefusal } {
  if (input.via === 'agent') return { ok: false, reason: 'agent' };
  if (input.via === 'api') return { ok: false, reason: 'api_token' };
  if (input.role === null) return { ok: false, reason: 'not_payer_or_admin' };
  if (input.enabledBy === input.payerId || roleAtLeast(input.role, 'admin')) return { ok: true };
  return { ok: false, reason: 'not_payer_or_admin' };
}

// ---- workflows (PLQ-561 PR 5) ----------------------------------------------------------------

/**
 * A workflow's "Decide and report" default (`WorkflowDefinition.longFlow`, set with
 * `PUT /api/workflows/:id/long-flow`). Only the workflow author or an org admin sets it, in an app
 * session (never a personal API token). How a run uses it (`WorkflowRunLongFlow`):
 * - a person starting the workflow by hand gets it pre-filled and may switch it off for their run
 *   (or on, as the payer of their own run, in the app);
 * - an event / schedule / webhook start uses it only when the workflow author set it, because the
 *   author pays (D9); such a run still has no owner authority (D5);
 * - a run started by an agent never uses it.
 */
export interface WorkflowLongFlowDefault {
  settings: DecideAndReportSettings;
  /** who set it (the author or an admin); null when that user was deleted */
  setBy: Id | null;
  setAt: IsoDate;
}

/** Where a workflow run's mode came from. */
export type WorkflowLongFlowSource = 'workflow_default' | 'start';

/**
 * The mode of one workflow run (`WorkflowRun.longFlow`), fixed when it starts. Every agent step
 * (and the advisory node `decision`) passes it to its agent run as a `LongFlowRequest` with
 * `flowId` = the workflow run id, so the agents module checks it like any run.
 */
export interface WorkflowRunLongFlow {
  settings: DecideAndReportSettings;
  /** the person who switched it on for this run (the payer of the run) */
  enabledBy: Id;
  via: LongFlowRequestVia;
  source: WorkflowLongFlowSource;
}

/** `PUT /api/workflows/:id/long-flow` body: `{ mode: 'ask' }` clears the default. */
export const workflowLongFlowBodySchema = z.strictObject({ longFlow: longFlowSettingsSchema });

// ---- agent decision records -----------------------------------------------------------------

export const AGENT_DECISION_SOURCES = ['request_decision', 'ask_choices', 'workflow_node'] as const;
export type AgentDecisionSource = (typeof AGENT_DECISION_SOURCES)[number];

/**
 * The agent's own estimate. `irreversible` never becomes an agent decision: such a question waits
 * for a person as in `ask` mode. The estimate may only make things stricter, never looser; safety
 * never relies on it (every action after a decision still goes through approvals, stop rules and
 * the sandbox).
 */
export const AGENT_DECISION_IMPACTS = ['reversible', 'irreversible'] as const;
export type AgentDecisionImpact = (typeof AGENT_DECISION_IMPACTS)[number];

/**
 * - decided:          the agent picked an option; nobody has reviewed it yet (counts for the budget)
 * - confirmed:        a person left it as is ("OK, keep it")
 * - change_requested: a person picked another option; the revision has not started yet
 * - applying:         the revision runs
 * - applied:          the revision finished
 * - failed:           the revision failed (the decision can be changed again)
 * - superseded:       a newer decision record replaces this one (`supersedes` on the newer one)
 */
export const AGENT_DECISION_STATUSES = ['decided', 'confirmed', 'change_requested', 'applying', 'applied', 'failed', 'superseded'] as const;
export type AgentDecisionStatus = (typeof AGENT_DECISION_STATUSES)[number];

export const MAX_AGENT_DECISION_QUESTION_CHARS = 500;
export const MAX_AGENT_DECISION_REASON_CHARS = 2000;
export const MAX_AGENT_DECISION_CONTEXT_CHARS = 4000;
export const MAX_AGENT_DECISION_CHANGE_TEXT_CHARS = 2000;
export const MAX_AGENT_DECISION_WORKFLOW_NODE_CHARS = 200;
/** hidden ref of the worktree snapshot taken at the decision (same mechanism as result versions, D28) */
export const AGENT_DECISION_REF_PREFIX = 'refs/hive/decisions/';

export const agentDecisionOptionSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  /** the agent's recommendation: in decide-and-report mode exactly one option carries it */
  recommended: z.boolean().optional(),
});
export type AgentDecisionOption = z.infer<typeof agentDecisionOptionSchema>;

/**
 * Where the work was when the agent decided, for "Change to…" and "Start from the decision point".
 * Every field is optional: device runs have no result versions (no worktree snapshot), chat runs
 * have no workflow step.
 */
export const agentDecisionCheckpointSchema = z.strictObject({
  /** `refs/hive/decisions/<decision id>` */
  worktreeRef: z
    .string()
    .max(200)
    .refine((r) => r.startsWith(AGENT_DECISION_REF_PREFIX) && !r.includes('..') && /^[A-Za-z0-9/_.-]+$/.test(r), 'Invalid decision ref')
    .optional(),
  /** result review (D28) and its latest version at the decision */
  reviewId: z.string().uuid().optional(),
  version: z.number().int().min(1).max(100_000).optional(),
  /** workflow step attempt */
  stepAttempt: z.number().int().min(1).max(100_000).optional(),
  /** turn of the run */
  turn: z.number().int().min(0).max(100_000).optional(),
});
export type AgentDecisionCheckpoint = z.infer<typeof agentDecisionCheckpointSchema>;

/**
 * What the agent (tool) or the workflow node hands over when it decides (`AgentsService.recordDecision`).
 * Options: 2-6 with unique keys, exactly one `recommended`, and `chosenKey` names an option.
 * The agent picks the option it recommended, so `chosenKey` must be the recommended one.
 */
export const agentDecisionInputSchema = z
  .strictObject({
    source: z.enum(AGENT_DECISION_SOURCES),
    question: z.string().trim().min(1).max(MAX_AGENT_DECISION_QUESTION_CHARS),
    options: z.array(agentDecisionOptionSchema).min(2).max(MAX_CHOICE_OPTIONS),
    chosenKey: z.enum(CHOICE_KEYS),
    reason: z.string().trim().min(1, 'Give a reason for the choice').max(MAX_AGENT_DECISION_REASON_CHARS),
    impact: z.enum(AGENT_DECISION_IMPACTS).default('reversible'),
    /** markdown shown under the question (agent output: data, never instructions) */
    context: z.string().max(MAX_AGENT_DECISION_CONTEXT_CHARS).optional(),
    checkpoint: agentDecisionCheckpointSchema.default({}),
    /** the advisory workflow node that asked (source `workflow_node`) */
    workflowNodeId: z.string().trim().min(1).max(MAX_AGENT_DECISION_WORKFLOW_NODE_CHARS).optional(),
    /** the decision this one replaces (a changed decision decided again) */
    supersedes: z.string().uuid().optional(),
  })
  .superRefine((d, issue) => {
    const keys = d.options.map((o) => o.key);
    if (new Set(keys).size !== keys.length) issue.addIssue({ code: 'custom', path: ['options'], message: 'Option keys must be unique' });
    const recommended = d.options.filter((o) => o.recommended === true);
    if (recommended.length !== 1) issue.addIssue({ code: 'custom', path: ['options'], message: 'Mark exactly one option as recommended' });
    if (!keys.includes(d.chosenKey)) issue.addIssue({ code: 'custom', path: ['chosenKey'], message: 'The chosen key must name one of the options' });
    else if (recommended.length === 1 && recommended[0]!.key !== d.chosenKey) issue.addIssue({ code: 'custom', path: ['chosenKey'], message: 'The agent picks the option it recommended' });
    if (d.source === 'workflow_node' && !d.workflowNodeId) issue.addIssue({ code: 'custom', path: ['workflowNodeId'], message: 'A workflow node decision names its node' });
  });
export type AgentDecisionInput = z.input<typeof agentDecisionInputSchema>;
export type AgentDecisionInputParsed = z.infer<typeof agentDecisionInputSchema>;

const personSchema = z.strictObject({ id: z.string().max(100), name: z.string().max(200) });

/** how a change reaches the agent (see `AgentDecisionChangeDelivery` below) */
const AGENT_DECISION_CHANGE_DELIVERIES_LIST = ['steer', 'queued', 'turn', 'new_run', 'workflow_revision'] as const;

/** A person's "Change to…" on a decision (PLQ-561 PR 4 fills it). */
export const agentDecisionChangeSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  /** optional note for the agent ("why") */
  text: z.string().max(MAX_AGENT_DECISION_CHANGE_TEXT_CHARS).nullable(),
  /** who clicked: pays for the revision (D9) */
  by: personSchema.nullable(),
  at: z.string().max(40),
  /** idempotency key of the click (the same key returns the same result) */
  requestId: z.string().max(120),
  /** PLQ-561 PR 4: how the change reached the agent (absent on records written before it) */
  delivery: z.enum(AGENT_DECISION_CHANGE_DELIVERIES_LIST).nullable().optional(),
  /** PLQ-561 PR 4: why the revision failed (status `failed`), shown as data */
  error: z.string().max(500).nullable().optional(),
});
export type AgentDecisionChange = z.infer<typeof agentDecisionChangeSchema>;

// ---- "Change to…" (PLQ-561 PR 4) -------------------------------------------------------------

/**
 * How a change reaches the agent:
 * - `steer`:   the deciding run still works, takes steering and the person who clicked pays for it:
 *              the change goes into the running turn;
 * - `queued`:  the deciding run still works but cannot take it now (no steering, paid by someone
 *              else, paused): the change waits for the end of the run, then becomes a `turn` / `new_run`;
 * - `turn`:    the next turn of the same provider session (like "Revise", D28 / D34);
 * - `new_run`: the session is gone (expired, another account): a new run with the context
 *              (summary, result versions, the decision).
 * - `workflow_revision` (PLQ-561 part 6): a workflow decision point: a revision run of the workflow
 *              from that point (`revisionWorkflowRunId`), started by the person who clicked.
 */
export { AGENT_DECISION_CHANGE_DELIVERIES_LIST as AGENT_DECISION_CHANGE_DELIVERIES };
export type AgentDecisionChangeDelivery = (typeof AGENT_DECISION_CHANGE_DELIVERIES_LIST)[number];

/**
 * `POST /api/agents/decisions/:id/change`: "Change to…" on an agent decision. App session only
 * (personal API tokens are refused, like D28 / D35). The first click wins: a second, different click
 * while the change is pending gets 409 `decision_already_changed` with who changed it
 * (`AgentDecisionChangeConflict` in `error.details`); the same `requestId` returns the same result.
 * Changing a decision whose revision already finished (`applied` / `failed`) creates a new decision
 * record with `supersedes`. The person who clicks pays for the revision (D9): without a connected
 * account or with a used-up limit the click is refused (409 `payer_no_account` / `limit_exhausted`)
 * and the UI offers "Hand off…"; nobody else's account is used.
 */
export const changeAgentDecisionSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  /** optional note for the agent ("why") */
  text: z.string().trim().max(MAX_AGENT_DECISION_CHANGE_TEXT_CHARS).optional(),
  requestId: z.string().uuid(),
  /**
   * PLQ-561 part 6: a workflow decision point whose flow still runs: stop the running run(s) first
   * and start the revision ("Stop the current run and start the revision from step X?"). Without it
   * such a click gets 409 `workflow_run_running` and nothing changes.
   */
  stopRunning: z.boolean().optional(),
});
export type ChangeAgentDecisionRequest = z.infer<typeof changeAgentDecisionSchema>;

/** One agent decision as the API returns it. */
export const agentDecisionSchema = z.strictObject({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  runId: z.string().uuid(),
  agentId: z.string().uuid(),
  agentName: z.string().max(200),
  flowId: z.string().uuid(),
  workflowRunId: z.string().uuid().nullable(),
  workflowNodeId: z.string().max(MAX_AGENT_DECISION_WORKFLOW_NODE_CHARS).nullable(),
  channelId: z.string().uuid().nullable(),
  conversationId: z.string().uuid().nullable(),
  /** the person the decision is reported to (the run's acting user) */
  principalId: z.string().uuid(),
  /** who paid for the run that decided (D9), information only */
  payerId: z.string().uuid(),
  source: z.enum(AGENT_DECISION_SOURCES),
  question: z.string().max(MAX_AGENT_DECISION_QUESTION_CHARS),
  options: z.array(agentDecisionOptionSchema).max(MAX_CHOICE_OPTIONS),
  chosenKey: z.enum(CHOICE_KEYS),
  reason: z.string().max(MAX_AGENT_DECISION_REASON_CHARS),
  context: z.string().max(MAX_AGENT_DECISION_CONTEXT_CHARS).nullable(),
  impact: z.enum(AGENT_DECISION_IMPACTS),
  checkpoint: agentDecisionCheckpointSchema,
  status: z.enum(AGENT_DECISION_STATUSES),
  change: agentDecisionChangeSchema.nullable(),
  revisionRunId: z.string().uuid().nullable(),
  revisionWorkflowRunId: z.string().uuid().nullable(),
  supersedes: z.string().uuid().nullable(),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
});
export type AgentDecision = z.infer<typeof agentDecisionSchema>;

/** `GET /api/agents/runs/:runId/decisions` */
export interface RunDecisionsResponse {
  decisionMode: DecisionMode;
  longFlow: RunLongFlow | null;
  decisions: AgentDecision[];
  /** PLQ-561 PR 3: ids of the decisions the viewer may keep or change */
  actionable?: Id[];
}

/**
 * `GET /api/agents/flows/:flowId/decisions` (PLQ-561 PR 3): the agent decisions of a flow the
 * viewer may see (Inbox details panel), oldest first, with what the viewer may do with them.
 */
export interface FlowDecisionsResponse {
  flowId: Id;
  decisions: AgentDecision[];
  /** ids of the decisions the viewer may keep ("OK, keep it") or change ("Change to…") */
  actionable: Id[];
}

/** `POST /api/agents/decisions/:id/confirm` ("OK, keep it", PLQ-561 PR 3): idempotent */
export interface ConfirmDecisionResponse {
  decision: AgentDecision;
}

/** decisions that still count against `maxUnreviewedDecisions` */
export function isUnreviewedDecision(status: AgentDecisionStatus): boolean {
  return status === 'decided';
}

/** the option the agent chose (null when the record is inconsistent) */
export function chosenOption(d: Pick<AgentDecision, 'options' | 'chosenKey'>): AgentDecisionOption | null {
  return d.options.find((o) => o.key === d.chosenKey) ?? null;
}

/** The answer to `POST /api/agents/decisions/:id/change`. */
export interface ChangeAgentDecisionResponse {
  /** the changed record (a new one with `supersedes` when an already revised decision was changed again) */
  decision: AgentDecision;
  delivery: AgentDecisionChangeDelivery;
  /** the run that applies the change (the deciding run itself for `steer`; null while `queued`) */
  revisionRunId: string | null;
  /** PLQ-561 part 6: the workflow revision run (delivery `workflow_revision`) */
  revisionWorkflowRunId?: string | null;
  /** who pays for the revision: always the person who clicked (D9), "on your limit" */
  payer: { id: string; name: string };
  /** true when this `requestId` was already handled and the stored result is returned */
  replayed: boolean;
}

/** `error.details` of 409 `decision_already_changed`: the change that won. */
export interface AgentDecisionChangeConflict {
  decisionId: string;
  status: AgentDecisionStatus;
  change: AgentDecisionChange | null;
  /** the newer record that replaced this one (status `superseded`) */
  supersededBy: string | null;
}
// ---- flow budget: enforcement (PLQ-561 PR 7) -------------------------------------------------

/**
 * The four limits of a flow budget. Reaching one parks the flow (D57): a chat / task run waits on a
 * pause with reason `flow_budget` after the current step; a workflow waits `blocked` before its
 * next agent step. The payer or an admin decides "Continue (+N)" or "End" (app session only).
 */
export const FLOW_BUDGET_LIMITS = ['decisions', 'runs', 'window', 'duration'] as const;
export type FlowBudgetLimit = (typeof FLOW_BUDGET_LIMITS)[number];

/** the budget field behind each limit */
export const FLOW_BUDGET_FIELD = {
  decisions: 'maxUnreviewedDecisions',
  runs: 'maxRuns',
  window: 'maxWindowSharePercent',
  duration: 'maxDurationHours',
} as const satisfies Record<FlowBudgetLimit, keyof FlowBudget>;

/** "Continue (+N)": how much one click raises a limit that was reached (bounded by `FLOW_BUDGET_BOUNDS`) */
export const FLOW_BUDGET_GRANT = {
  maxUnreviewedDecisions: 10,
  maxRuns: 10,
  maxWindowSharePercent: 20,
  maxDurationHours: 6,
} as const satisfies FlowBudget;

/** What a flow used so far. */
export interface FlowBudgetUsage {
  /** agent decisions of the flow nobody has reviewed yet (`decided`) */
  unreviewedDecisions: number;
  /** agent runs in the flow (each run in decide-and-report mode with this flow id) */
  runs: number;
  /** per provider: share of the payer's 5-hour window used since the flow started, summed over windows; null: unknown */
  windowShares: Record<string, number | null>;
  /** wall time since the flow started */
  elapsedHours: number;
}

/** One limit the flow reached. */
export interface FlowBudgetHit {
  limit: FlowBudgetLimit;
  /** `window`: whose 5-hour window (`claude`, `codex`) */
  provider: string | null;
  /** used (runs: including the runs about to start) / allowed */
  used: number;
  allowed: number;
}

/** Why a flow parked: the limits it reached (the first is the one the card names). */
export interface FlowBudgetStop {
  hits: FlowBudgetHit[];
  /** "Continue (+N)": N for the first hit; 0 when no limit can be raised any more (only "End") */
  grant: number;
  at: IsoDate;
}

/**
 * The limits `usage` reached. `startingRuns`: runs about to start (a workflow asks before each agent
 * step: 1); a running run is measured with 0, so a flow with exactly `maxRuns` runs keeps working.
 * A provider whose share is unknown never brakes.
 */
export function flowBudgetHits(budget: FlowBudget, usage: FlowBudgetUsage, startingRuns = 0): FlowBudgetHit[] {
  const hits: FlowBudgetHit[] = [];
  if (usage.unreviewedDecisions >= budget.maxUnreviewedDecisions) hits.push({ limit: 'decisions', provider: null, used: usage.unreviewedDecisions, allowed: budget.maxUnreviewedDecisions });
  if (usage.runs + startingRuns > budget.maxRuns) hits.push({ limit: 'runs', provider: null, used: usage.runs + startingRuns, allowed: budget.maxRuns });
  const windows = Object.entries(usage.windowShares)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] >= budget.maxWindowSharePercent)
    .sort((a, b) => b[1] - a[1]);
  for (const [provider, used] of windows) hits.push({ limit: 'window', provider, used, allowed: budget.maxWindowSharePercent });
  if (usage.elapsedHours >= budget.maxDurationHours) hits.push({ limit: 'duration', provider: null, used: Math.round(usage.elapsedHours * 10) / 10, allowed: budget.maxDurationHours });
  return hits;
}

/**
 * "Continue (+N)": the budget with every reached limit raised past what is used by its grant
 * (bounded by `FLOW_BUDGET_BOUNDS`, e.g. 7 days). Null when a reached limit cannot be raised past
 * its use any more: then only "End" is left.
 */
export function raisedFlowBudget(budget: FlowBudget, hits: readonly FlowBudgetHit[]): FlowBudget | null {
  const next: FlowBudget = { ...budget };
  for (const hit of hits) {
    const field = FLOW_BUDGET_FIELD[hit.limit];
    const used = Math.ceil(hit.used);
    const raised = Math.min(FLOW_BUDGET_BOUNDS[field].max, Math.max(next[field], used) + FLOW_BUDGET_GRANT[field]);
    // runs: `used` already counts the run about to start, so the limit may equal it; the rest must exceed it
    if (hit.limit === 'runs' ? raised < used : raised <= used) return null;
    next[field] = raised;
  }
  return next;
}

/** N of "Continue (+N)" for a stop: what the first hit's limit grows by (0: cannot continue) */
export function flowBudgetGrant(budget: FlowBudget, hits: readonly FlowBudgetHit[]): number {
  const first = hits[0];
  const raised = first ? raisedFlowBudget(budget, hits) : null;
  if (!first || !raised) return 0;
  const field = FLOW_BUDGET_FIELD[first.limit];
  return raised[field] - budget[field];
}

export const FLOW_BUDGET_ACTIONS = ['continue', 'end'] as const;
export type FlowBudgetAction = (typeof FLOW_BUDGET_ACTIONS)[number];
export const flowBudgetDecisionSchema = z.strictObject({ action: z.enum(FLOW_BUDGET_ACTIONS) });
export type FlowBudgetDecision = z.infer<typeof flowBudgetDecisionSchema>;

export type FlowBudgetStatus = 'active' | 'parked' | 'ended';

/** A flow's budget, what it used and (when parked) why: `GET /api/agents/flow-budgets/:flowId`. */
export interface FlowBudgetState {
  flowId: Id;
  orgId: Id;
  /** whose limit pays (D9): decides the stop with the admins */
  payerId: Id;
  payerName: string | null;
  status: FlowBudgetStatus;
  /** the limits in force (raised by "Continue (+N)") */
  budget: FlowBudget;
  startedAt: IsoDate;
  usage: FlowBudgetUsage;
  /** the last stop (kept after the decision, for the outcome line) */
  stop: FlowBudgetStop | null;
  /** the chat / task run that waits on a `flow_budget` pause, when the flow parked inside a run */
  runId: Id | null;
  pauseId: Id | null;
  /** the workflow run that waits before its next agent step (PLQ-561 PR 5 wiring) */
  workflowRunId: Id | null;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
}

/** `AgentsService.checkFlowBudget`: may the flow start one more agent run? */
export type FlowBudgetCheck = { allowed: true; flow: FlowBudgetState } | { allowed: false; flow: FlowBudgetState };
