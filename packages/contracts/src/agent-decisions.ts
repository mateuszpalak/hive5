import { z } from 'zod';
import { CHOICE_KEYS, MAX_CHOICE_OPTIONS } from './choices.ts';
import { roleAtLeast, type OrgRole } from './identity.ts';
import type { Id, IsoDate } from './primitives.ts';

export const DECISION_MODES = ['ask', 'decide_and_report'] as const;
export type DecisionMode = (typeof DECISION_MODES)[number];

export const TOOL_APPROVAL_POLICIES = ['wait', 'refuse_after_15m'] as const;
export type ToolApprovalPolicy = (typeof TOOL_APPROVAL_POLICIES)[number];
export const DEFAULT_TOOL_APPROVAL_POLICY: ToolApprovalPolicy = 'wait';
export const TOOL_APPROVAL_REFUSE_AFTER_MS = 15 * 60_000;

export const FLOW_BUDGET_BOUNDS = {
  maxUnreviewedDecisions: { min: 1, max: 200 },
  maxRuns: { min: 1, max: 500 },
  maxWindowSharePercent: { min: 1, max: 500 },
  maxDurationHours: { min: 1, max: 7 * 24 },
} as const;

export const DEFAULT_FLOW_BUDGET = {
  maxUnreviewedDecisions: 20,
  maxRuns: 50,
  maxWindowSharePercent: 60,
  maxDurationHours: 24,
} as const satisfies FlowBudget;

const bounded = (b: { min: number; max: number }) => z.number().int().min(b.min).max(b.max);

export const flowBudgetSchema = z.strictObject({
  maxUnreviewedDecisions: bounded(FLOW_BUDGET_BOUNDS.maxUnreviewedDecisions),
  maxRuns: bounded(FLOW_BUDGET_BOUNDS.maxRuns),
  maxWindowSharePercent: bounded(FLOW_BUDGET_BOUNDS.maxWindowSharePercent),
  maxDurationHours: bounded(FLOW_BUDGET_BOUNDS.maxDurationHours),
});
export type FlowBudget = z.infer<typeof flowBudgetSchema>;

export const longFlowSettingsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('ask') }),
  z.strictObject({
    mode: z.literal('decide_and_report'),
    budget: flowBudgetSchema,
    toolApprovalPolicy: z.enum(TOOL_APPROVAL_POLICIES).default(DEFAULT_TOOL_APPROVAL_POLICY),
    planFirstAtStart: z.boolean(),
    resumeAfterReset: z.boolean().default(false),
  }),
]);
export type LongFlowSettings = z.infer<typeof longFlowSettingsSchema>;
export type LongFlowSettingsInput = z.input<typeof longFlowSettingsSchema>;
export type DecideAndReportSettings = Extract<LongFlowSettings, { mode: 'decide_and_report' }>;

export interface RunLongFlow {
  runId: Id;
  orgId: Id;
  flowId: Id;
  mode: 'decide_and_report';
  budget: FlowBudget;
  toolApprovalPolicy: ToolApprovalPolicy;
  planFirstAtStart: boolean;
  resumeAfterReset: boolean;
  enabledBy: Id | null;
  createdAt: IsoDate;
}

export type LongFlowRequestVia = 'app' | 'api' | 'agent';

export interface LongFlowRequest {
  settings: LongFlowSettings;
  enabledBy: Id;
  via: LongFlowRequestVia;
  flowId?: Id;
}

export type LongFlowRefusal = 'api_token' | 'agent' | 'not_payer_or_admin';

export function canEnableDecideAndReport(input: { enabledBy: Id; via: LongFlowRequestVia; payerId: Id; role: OrgRole | null }): { ok: true } | { ok: false; reason: LongFlowRefusal } {
  if (input.via === 'agent') return { ok: false, reason: 'agent' };
  if (input.via === 'api') return { ok: false, reason: 'api_token' };
  if (input.role === null) return { ok: false, reason: 'not_payer_or_admin' };
  if (input.enabledBy === input.payerId || roleAtLeast(input.role, 'admin')) return { ok: true };
  return { ok: false, reason: 'not_payer_or_admin' };
}

export interface WorkflowLongFlowDefault {
  settings: DecideAndReportSettings;
  setBy: Id | null;
  setAt: IsoDate;
}

export type WorkflowLongFlowSource = 'workflow_default' | 'start';

export interface WorkflowRunLongFlow {
  settings: DecideAndReportSettings;
  enabledBy: Id;
  via: LongFlowRequestVia;
  source: WorkflowLongFlowSource;
}

export const workflowLongFlowBodySchema = z.strictObject({ longFlow: longFlowSettingsSchema });

export const AGENT_DECISION_SOURCES = ['request_decision', 'ask_choices', 'workflow_node'] as const;
export type AgentDecisionSource = (typeof AGENT_DECISION_SOURCES)[number];

export const AGENT_DECISION_IMPACTS = ['reversible', 'irreversible'] as const;
export type AgentDecisionImpact = (typeof AGENT_DECISION_IMPACTS)[number];

export const AGENT_DECISION_STATUSES = ['decided', 'confirmed', 'change_requested', 'applying', 'applied', 'failed', 'superseded'] as const;
export type AgentDecisionStatus = (typeof AGENT_DECISION_STATUSES)[number];

export const MAX_AGENT_DECISION_QUESTION_CHARS = 500;
export const MAX_AGENT_DECISION_REASON_CHARS = 2000;
export const MAX_AGENT_DECISION_CONTEXT_CHARS = 4000;
export const MAX_AGENT_DECISION_CHANGE_TEXT_CHARS = 2000;
export const MAX_AGENT_DECISION_WORKFLOW_NODE_CHARS = 200;
export const AGENT_DECISION_REF_PREFIX = 'refs/hive/decisions/';

export const agentDecisionOptionSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  recommended: z.boolean().optional(),
});
export type AgentDecisionOption = z.infer<typeof agentDecisionOptionSchema>;

export const agentDecisionCheckpointSchema = z.strictObject({
  worktreeRef: z
    .string()
    .max(200)
    .refine((r) => r.startsWith(AGENT_DECISION_REF_PREFIX) && !r.includes('..') && /^[A-Za-z0-9/_.-]+$/.test(r), 'Invalid decision ref')
    .optional(),
  reviewId: z.string().uuid().optional(),
  version: z.number().int().min(1).max(100_000).optional(),
  stepAttempt: z.number().int().min(1).max(100_000).optional(),
  turn: z.number().int().min(0).max(100_000).optional(),
});
export type AgentDecisionCheckpoint = z.infer<typeof agentDecisionCheckpointSchema>;

export const agentDecisionInputSchema = z
  .strictObject({
    source: z.enum(AGENT_DECISION_SOURCES),
    question: z.string().trim().min(1).max(MAX_AGENT_DECISION_QUESTION_CHARS),
    options: z.array(agentDecisionOptionSchema).min(2).max(MAX_CHOICE_OPTIONS),
    chosenKey: z.enum(CHOICE_KEYS),
    reason: z.string().trim().min(1, 'Give a reason for the choice').max(MAX_AGENT_DECISION_REASON_CHARS),
    impact: z.enum(AGENT_DECISION_IMPACTS).default('reversible'),
    context: z.string().max(MAX_AGENT_DECISION_CONTEXT_CHARS).optional(),
    checkpoint: agentDecisionCheckpointSchema.default({}),
    workflowNodeId: z.string().trim().min(1).max(MAX_AGENT_DECISION_WORKFLOW_NODE_CHARS).optional(),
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

const AGENT_DECISION_CHANGE_DELIVERIES_LIST = ['steer', 'queued', 'turn', 'new_run', 'workflow_revision'] as const;

export const agentDecisionChangeSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  text: z.string().max(MAX_AGENT_DECISION_CHANGE_TEXT_CHARS).nullable(),
  by: personSchema.nullable(),
  at: z.string().max(40),
  requestId: z.string().max(120),
  delivery: z.enum(AGENT_DECISION_CHANGE_DELIVERIES_LIST).nullable().optional(),
  error: z.string().max(500).nullable().optional(),
});
export type AgentDecisionChange = z.infer<typeof agentDecisionChangeSchema>;

export { AGENT_DECISION_CHANGE_DELIVERIES_LIST as AGENT_DECISION_CHANGE_DELIVERIES };
export type AgentDecisionChangeDelivery = (typeof AGENT_DECISION_CHANGE_DELIVERIES_LIST)[number];

export const changeAgentDecisionSchema = z.strictObject({
  key: z.enum(CHOICE_KEYS),
  text: z.string().trim().max(MAX_AGENT_DECISION_CHANGE_TEXT_CHARS).optional(),
  requestId: z.string().uuid(),
  stopRunning: z.boolean().optional(),
});
export type ChangeAgentDecisionRequest = z.infer<typeof changeAgentDecisionSchema>;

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
  principalId: z.string().uuid(),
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

export interface RunDecisionsResponse {
  decisionMode: DecisionMode;
  longFlow: RunLongFlow | null;
  decisions: AgentDecision[];
  actionable?: Id[];
}

export interface FlowDecisionsResponse {
  flowId: Id;
  decisions: AgentDecision[];
  actionable: Id[];
}

export interface ConfirmDecisionResponse {
  decision: AgentDecision;
}

export function isUnreviewedDecision(status: AgentDecisionStatus): boolean {
  return status === 'decided';
}

export function chosenOption(d: Pick<AgentDecision, 'options' | 'chosenKey'>): AgentDecisionOption | null {
  return d.options.find((o) => o.key === d.chosenKey) ?? null;
}

export interface ChangeAgentDecisionResponse {
  decision: AgentDecision;
  delivery: AgentDecisionChangeDelivery;
  revisionRunId: string | null;
  revisionWorkflowRunId?: string | null;
  payer: { id: string; name: string };
  replayed: boolean;
}

export interface AgentDecisionChangeConflict {
  decisionId: string;
  status: AgentDecisionStatus;
  change: AgentDecisionChange | null;
  supersededBy: string | null;
}

export const FLOW_BUDGET_LIMITS = ['decisions', 'runs', 'window', 'duration'] as const;
export type FlowBudgetLimit = (typeof FLOW_BUDGET_LIMITS)[number];

export const FLOW_BUDGET_FIELD = {
  decisions: 'maxUnreviewedDecisions',
  runs: 'maxRuns',
  window: 'maxWindowSharePercent',
  duration: 'maxDurationHours',
} as const satisfies Record<FlowBudgetLimit, keyof FlowBudget>;

export const FLOW_BUDGET_GRANT = {
  maxUnreviewedDecisions: 10,
  maxRuns: 10,
  maxWindowSharePercent: 20,
  maxDurationHours: 6,
} as const satisfies FlowBudget;

export interface FlowBudgetUsage {
  unreviewedDecisions: number;
  runs: number;
  windowShares: Record<string, number | null>;
  elapsedHours: number;
}

export interface FlowBudgetHit {
  limit: FlowBudgetLimit;
  provider: string | null;
  used: number;
  allowed: number;
}

export interface FlowBudgetStop {
  hits: FlowBudgetHit[];
  grant: number;
  at: IsoDate;
}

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

export function raisedFlowBudget(budget: FlowBudget, hits: readonly FlowBudgetHit[]): FlowBudget | null {
  const next: FlowBudget = { ...budget };
  for (const hit of hits) {
    const field = FLOW_BUDGET_FIELD[hit.limit];
    const used = Math.ceil(hit.used);
    const raised = Math.min(FLOW_BUDGET_BOUNDS[field].max, Math.max(next[field], used) + FLOW_BUDGET_GRANT[field]);
    if (hit.limit === 'runs' ? raised < used : raised <= used) return null;
    next[field] = raised;
  }
  return next;
}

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

export interface FlowBudgetState {
  flowId: Id;
  orgId: Id;
  payerId: Id;
  payerName: string | null;
  status: FlowBudgetStatus;
  budget: FlowBudget;
  startedAt: IsoDate;
  usage: FlowBudgetUsage;
  stop: FlowBudgetStop | null;
  runId: Id | null;
  pauseId: Id | null;
  workflowRunId: Id | null;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
}

export type FlowBudgetCheck = { allowed: true; flow: FlowBudgetState } | { allowed: false; flow: FlowBudgetState };
