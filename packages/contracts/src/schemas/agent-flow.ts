import { z } from 'zod';
import {
  AGENT_DECISION_CHANGE_DELIVERIES,
  AGENT_DECISION_STATUSES,
  agentDecisionSchema,
  type AgentDecision,
  type ChangeAgentDecisionResponse,
  type ConfirmDecisionResponse,
  type FlowBudget,
  type FlowBudgetState,
  type FlowBudgetStop,
  type FlowBudgetUsage,
  type FlowDecisionsResponse,
  type RunDecisionsResponse,
  type RunLongFlow,
} from '../agent-decisions.ts';
import type { AgentChainLimits, AgentChainSettings, ChainBrake, ChainStep, LimitPause } from '../limit-guard.ts';
import { RUN_PLAN_STATUSES, type PlanFirstChannelSetting, type RunPlan } from '../plan-first.ts';
import { CONTINUE_RUN_MODES, type ContinueRunPreview, type ContinueRunResponse, type ReleaseRunResponse } from '../run-continue.ts';
import type { ApproveAndFinishResponse, RunToolRefusalsResponse, ToolRefusal } from '../tool-refusals.ts';
import { agentRunDetailsSchema } from '../api-responses.ts';
import { conforms, droppable, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const personSchema = z.looseObject({ id: idSchema, name: z.string() });

export const agentDecisionWireSchema = conforms<AgentDecision>()(
  z.looseObject({
    ...agentDecisionSchema.shape,
    status: tolerantEnum(AGENT_DECISION_STATUSES, 'superseded'),
    change: unvalidatedObject<NonNullable<AgentDecision['change']>>().nullable(),
    checkpoint: unvalidatedObject<AgentDecision['checkpoint']>(),
  }),
);

export const runDecisionsResponseSchema = conforms<RunDecisionsResponse>()(
  z.looseObject({
    decisionMode: tolerantEnum(['ask', 'decide_and_report'], 'ask'),
    longFlow: unvalidatedObject<RunLongFlow>().nullable(),
    decisions: z.array(agentDecisionWireSchema),
    actionable: z.array(idSchema).optional(),
  }),
);

export const flowDecisionsResponseSchema = conforms<FlowDecisionsResponse>()(z.looseObject({ flowId: idSchema, decisions: z.array(agentDecisionWireSchema), actionable: z.array(idSchema) }));

export const confirmDecisionResponseSchema = conforms<ConfirmDecisionResponse>()(z.looseObject({ decision: agentDecisionWireSchema }));

export const changeAgentDecisionResponseSchema = conforms<ChangeAgentDecisionResponse>()(
  z.looseObject({
    decision: agentDecisionWireSchema,
    delivery: tolerantEnum(AGENT_DECISION_CHANGE_DELIVERIES, 'queued'),
    revisionRunId: nullableId,
    revisionWorkflowRunId: nullableId.optional(),
    payer: personSchema,
    replayed: z.boolean(),
  }),
);

export const flowBudgetStateSchema = conforms<FlowBudgetState>()(
  z.looseObject({
    flowId: idSchema,
    orgId: idSchema,
    payerId: idSchema,
    payerName: z.string().nullable(),
    status: tolerantEnum(['active', 'parked', 'ended'], 'ended'),
    budget: unvalidatedObject<FlowBudget>(),
    startedAt: isoDateSchema,
    usage: unvalidatedObject<FlowBudgetUsage>(),
    stop: unvalidatedObject<FlowBudgetStop>().nullable(),
    runId: nullableId,
    pauseId: nullableId,
    workflowRunId: nullableId,
    decidedBy: nullableId,
    decidedAt: nullableDate,
  }),
);

export const flowBudgetResponseSchema = conforms<{ flow: FlowBudgetState }>()(z.looseObject({ flow: flowBudgetStateSchema }));

const chatRefSchema = z.looseObject({ channelId: idSchema, threadId: nullableId, triggerMessageId: nullableId, conversationId: nullableId });

export const limitPauseSchema = conforms<LimitPause>()(
  z.looseObject({
    id: idSchema,
    reason: tolerantEnum(['limit', 'restart', 'flow_budget'], 'limit'),
    flowBudget: droppable(z.looseObject({ flowId: idSchema, stop: unvalidatedObject<FlowBudgetStop>() }).nullable()),
    runId: idSchema,
    agentId: idSchema,
    agentName: z.string(),
    orgId: idSchema,
    payerId: idSchema,
    payerName: z.string().nullable(),
    actingUserId: idSchema,
    windowId: z.string(),
    windowLabel: z.string(),
    usedPercent: z.number(),
    resetsAt: nullableDate,
    status: tolerantEnum(['pending', 'scheduled', 'continued', 'handed_off', 'cancelled', 'resumed'], 'cancelled'),
    resumeAt: nullableDate,
    decidedBy: nullableId,
    decidedAt: nullableDate,
    createdAt: isoDateSchema,
    title: z.string(),
    chat: chatRefSchema.nullable(),
  }),
);

export const limitPausesResponseSchema = conforms<{ pauses: LimitPause[] }>()(z.looseObject({ pauses: z.array(limitPauseSchema) }));
export const limitPauseResponseSchema = conforms<{ pause: LimitPause }>()(z.looseObject({ pause: limitPauseSchema }));
export const runLimitPauseResponseSchema = conforms<{ pause: LimitPause | null }>()(z.looseObject({ pause: limitPauseSchema.nullable() }));

const chainStepSchema = conforms<ChainStep>()(
  z.looseObject({
    runId: idSchema,
    agentId: idSchema,
    agentName: z.string(),
    calledBy: z.looseObject({ kind: tolerantEnum(['user', 'agent'], 'user'), id: idSchema, name: z.string() }),
    status: z.string(),
    costUsd: z.number(),
  }),
);

export const chainBrakeSchema = conforms<ChainBrake>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    channelId: idSchema,
    channelName: z.string(),
    chainId: idSchema,
    payerId: idSchema,
    payerName: z.string().nullable(),
    status: tolerantEnum(['pending', 'continued', 'stopped'], 'stopped'),
    reason: tolerantEnum(['runs', 'percent'], 'runs'),
    provider: z.string(),
    runCount: z.number(),
    allowedRuns: z.number(),
    percentUsed: z.number().nullable(),
    allowedPercent: z.number(),
    payerFiveHourPercent: z.number().nullable(),
    costUsd: z.number(),
    steps: z.array(chainStepSchema),
    triggerMessageId: idSchema,
    pendingAgentIds: z.array(idSchema),
    pendingAgentNames: z.array(z.string()),
    grant: z.number(),
    decidedBy: nullableId,
    decidedAt: nullableDate,
    createdAt: isoDateSchema,
  }),
);

export const chainBrakesResponseSchema = conforms<{ brakes: ChainBrake[] }>()(z.looseObject({ brakes: z.array(chainBrakeSchema) }));
export const chainBrakeResponseSchema = conforms<{ brake: ChainBrake }>()(z.looseObject({ brake: chainBrakeSchema }));

const chainLimitsSchema = conforms<AgentChainLimits>()(z.looseObject({ maxRuns: z.number(), maxFiveHourPercent: z.number() }));

export const agentChainSettingsResponseSchema = conforms<{ settings: AgentChainSettings }>()(
  z.looseObject({
    settings: z.looseObject({
      org: chainLimitsSchema,
      orgIsDefault: z.boolean(),
      channels: z.array(z.looseObject({ channelId: idSchema, channelName: z.string(), limits: chainLimitsSchema })),
    }),
  }),
);

export const runPlanSchema = conforms<RunPlan>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    orgId: idSchema,
    agentId: idSchema,
    agentName: z.string(),
    actingUserId: idSchema,
    version: z.number(),
    markdown: z.string(),
    source: tolerantEnum(['exit_plan_mode', 'submit_plan'], 'submit_plan'),
    status: tolerantEnum(RUN_PLAN_STATUSES, 'cancelled'),
    feedback: z.string().nullable(),
    decidedBy: personSchema.nullable(),
    decidedAt: nullableDate,
    createdAt: isoDateSchema,
    title: z.string(),
    chat: chatRefSchema.nullable(),
  }),
);

export const runPlansResponseSchema = conforms<{ plans: RunPlan[] }>()(z.looseObject({ plans: z.array(runPlanSchema) }));
export const runPlanResponseSchema = conforms<{ plan: RunPlan }>()(z.looseObject({ plan: runPlanSchema }));

export const planFirstChannelResponseSchema = conforms<{ setting: PlanFirstChannelSetting }>()(
  z.looseObject({ setting: z.looseObject({ channelId: idSchema, planFirst: z.boolean(), updatedBy: personSchema.nullable(), updatedAt: nullableDate }) }),
);

export const continueRunPreviewSchema = conforms<ContinueRunPreview>()(
  z.looseObject({
    runId: idSchema,
    mode: tolerantEnum(CONTINUE_RUN_MODES, null).nullable(),
    payer: z.boolean(),
    outsideWorkflow: z.boolean(),
    direct: z.boolean(),
    windowEndsAt: nullableDate,
    waiting: z.boolean(),
    canEnd: z.boolean(),
  }),
);

export const continueRunResponseSchema = conforms<ContinueRunResponse>()(
  z.looseObject({ run: agentRunDetailsSchema, mode: tolerantEnum(CONTINUE_RUN_MODES, 'new_session'), continuesRunId: idSchema }),
);

export const releaseRunResponseSchema = conforms<ReleaseRunResponse>()(z.looseObject({ runId: idSchema, deviceNotified: z.boolean() }));

const toolRefusalSchema = conforms<ToolRefusal>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    agentId: idSchema,
    approvalId: idSchema,
    principalId: idSchema,
    title: z.string(),
    tool: z.string().nullable(),
    waitedMs: z.number(),
    refusedAt: isoDateSchema,
    finish: z.looseObject({ by: personSchema.nullable(), at: isoDateSchema, runId: nullableId, usedAt: nullableDate }).nullable(),
  }),
);

export const runToolRefusalsResponseSchema = conforms<RunToolRefusalsResponse>()(z.looseObject({ refusals: z.array(toolRefusalSchema) }));

export const approveAndFinishResponseSchema = conforms<ApproveAndFinishResponse>()(z.looseObject({ refusal: toolRefusalSchema, runId: idSchema }));
