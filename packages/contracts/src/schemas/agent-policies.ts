import { z } from 'zod';
import type { AgentFeedbackItem, AgentFeedbackSummary, AgentInstructionProposal } from '../agent-learning.ts';
import { AGENT_FEEDBACK_REASONS } from '../agent-learning.ts';
import { AUTONOMY_LEVELS, AUTONOMY_SCOPES, type AutoDecisionEntry, type AutoDecisionsResponse, type AutonomySetting, type AutonomyView, type EffectiveAutonomy } from '../autonomy.ts';
import type { EGRESS_DEFAULT_GROUPS, EgressOrgPolicy, EgressProjectOverride, EgressProjectPolicy, EgressSettingsResponse } from '../egress.ts';
import type { AgentPermissionRule, PermissionRuleOptions } from '../permission-rules.ts';
import type { AgentStopRule, StopRuleInfo, StopRulesListing } from '../stop-rules.ts';
import { WORKTREE_MERGE_CLEANUP_MODES, type WorktreeCleanup, type WorktreeCleanupListing, type WorktreeMergeCleanup } from '../worktree-cleanup.ts';
import { agentPermissionRuleSchema } from './agents-providers.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const personSchema = z.looseObject({ id: idSchema, name: z.string() });

export const instructionProposalSchema = conforms<AgentInstructionProposal>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    agentId: idSchema,
    agentName: z.string(),
    runId: nullableId,
    proposedBy: personSchema.nullable(),
    baseInstructions: z.string(),
    proposedInstructions: z.string(),
    currentInstructions: z.string(),
    rationale: z.string(),
    status: tolerantEnum(['pending', 'accepted', 'rejected', 'superseded'], 'superseded'),
    decidedBy: personSchema.nullable(),
    decidedAt: nullableDate,
    decisionNote: z.string(),
    appliedInstructions: z.string().nullable(),
    createdAt: isoDateSchema,
  }),
);

export const instructionProposalsResponseSchema = conforms<{ proposals: AgentInstructionProposal[] }>()(z.looseObject({ proposals: z.array(instructionProposalSchema) }));
export const instructionProposalResponseSchema = conforms<{ proposal: AgentInstructionProposal }>()(z.looseObject({ proposal: instructionProposalSchema }));

const feedbackReasonSchema = tolerantEnum(AGENT_FEEDBACK_REASONS, 'wrong');

const feedbackItemSchema = conforms<AgentFeedbackItem>()(
  z.looseObject({
    id: idSchema,
    rating: tolerantEnum(['up', 'down'], 'down'),
    reasons: z.array(feedbackReasonSchema),
    comment: z.string(),
    user: personSchema,
    runId: nullableId,
    channelId: idSchema,
    messageId: idSchema,
    memoryId: nullableId,
    createdAt: isoDateSchema,
  }),
);

export const agentFeedbackSummarySchema = conforms<AgentFeedbackSummary>()(
  z.looseObject({
    days: z.number(),
    up: z.number(),
    down: z.number(),
    reasons: z.array(z.looseObject({ reason: feedbackReasonSchema, count: z.number() })),
    recent: z.array(feedbackItemSchema),
  }),
);

export const permissionRuleOptionsResponseSchema = conforms<{ options: PermissionRuleOptions }>()(z.looseObject({ options: unvalidatedObject<PermissionRuleOptions>() }));
export const permissionRulesResponseSchema = conforms<{ rules: AgentPermissionRule[] }>()(z.looseObject({ rules: z.array(agentPermissionRuleSchema) }));
export const permissionRuleResponseSchema = conforms<{ rule: AgentPermissionRule }>()(z.looseObject({ rule: agentPermissionRuleSchema }));

const egressOrgPolicyWireSchema = conforms<EgressOrgPolicy>()(
  z.looseObject({
    enforced: z.boolean(),
    includeDefaults: z.boolean(),
    allow: z.array(z.string()),
    agentExtraDomains: z.boolean().default(false),
    agentFullAccess: z.boolean().default(false),
  }),
);

const egressProjectPolicyWireSchema = conforms<EgressProjectPolicy>()(z.looseObject({ enforce: z.boolean(), add: z.array(z.string()), remove: z.array(z.string()) }));

const egressProjectOverrideSchema = conforms<EgressProjectOverride>()(z.looseObject({ projectId: idSchema, projectName: z.string(), policy: egressProjectPolicyWireSchema, updatedAt: isoDateSchema }));

export const egressSettingsResponseSchema = conforms<EgressSettingsResponse>()(
  z.looseObject({
    org: egressOrgPolicyWireSchema,
    updatedAt: nullableDate,
    projects: z.array(egressProjectOverrideSchema),
    defaults: z.custom<typeof EGRESS_DEFAULT_GROUPS>((v) => Array.isArray(v), 'Expected an array'),
    canManage: z.boolean(),
  }),
);

export const egressOrgResponseSchema = conforms<{ org: EgressOrgPolicy }>()(z.looseObject({ org: egressOrgPolicyWireSchema }));
export const egressProjectResponseSchema = conforms<{ project: EgressProjectOverride }>()(z.looseObject({ project: egressProjectOverrideSchema }));

const worktreeCleanupSchema = conforms<WorktreeCleanup>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    taskId: nullableId,
    taskTitle: z.string().nullable(),
    projectId: nullableId,
    projectName: z.string().nullable(),
    repoId: nullableId.optional(),
    branch: z.string(),
    repo: z.string(),
    pullNumber: z.number(),
    pullUrl: z.string().nullable(),
    status: tolerantEnum(['pending', 'removed', 'kept', 'failed'], 'failed'),
    blockers: z.array(tolerantEnum(['dirty', 'unmerged_commits', 'active_run'], 'dirty')),
    automatic: z.boolean(),
    error: z.string().nullable(),
    decidedBy: nullableId,
    decidedByName: z.string().nullable(),
    decidedAt: nullableDate,
    createdAt: isoDateSchema,
    canDecide: z.boolean(),
  }),
);

const mergeCleanupSchema = tolerantEnum(WORKTREE_MERGE_CLEANUP_MODES, 'ask');

export const worktreeCleanupListingSchema = conforms<WorktreeCleanupListing>()(z.looseObject({ onMerge: mergeCleanupSchema, canManage: z.boolean(), cleanups: z.array(worktreeCleanupSchema) }));

export const worktreeCleanupSettingsResponseSchema = conforms<{ onMerge: WorktreeMergeCleanup }>()(z.looseObject({ onMerge: mergeCleanupSchema }));
export const worktreeCleanupResponseSchema = conforms<{ cleanup: WorktreeCleanup }>()(z.looseObject({ cleanup: worktreeCleanupSchema }));

const stopRuleInfoSchema = conforms<StopRuleInfo>()(z.looseObject({ id: z.string(), label: z.string(), description: z.string(), builtin: z.boolean(), examples: z.array(z.string()).optional() }));

const agentStopRuleSchema = conforms<AgentStopRule>()(
  z.looseObject({
    id: z.string(),
    label: z.string(),
    pattern: z.string(),
    description: z.string().nullable(),
    orgId: idSchema,
    projectId: nullableId,
    createdBy: nullableId,
    createdAt: isoDateSchema,
    projectName: z.string().nullable().optional(),
    createdByName: z.string().nullable().optional(),
  }),
);

export const stopRulesListingSchema = conforms<StopRulesListing>()(z.looseObject({ builtin: z.array(stopRuleInfoSchema), custom: z.array(agentStopRuleSchema), canManage: z.boolean() }));

export const stopRuleResponseSchema = conforms<{ rule: AgentStopRule }>()(z.looseObject({ rule: agentStopRuleSchema }));

const autonomyLevelSchema = tolerantEnum(AUTONOMY_LEVELS, 'ask');
const autonomyScopeSchema = tolerantEnum(AUTONOMY_SCOPES, 'run');

const autonomySettingSchema = conforms<AutonomySetting>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    scope: autonomyScopeSchema,
    scopeId: idSchema,
    userId: nullableId,
    level: autonomyLevelSchema,
    setBy: nullableId,
    setAt: isoDateSchema,
    scopeName: z.string().nullable().optional(),
    setByName: z.string().nullable().optional(),
  }),
);

export const autonomyViewSchema = conforms<AutonomyView>()(
  z.looseObject({
    effective: unvalidatedObject<EffectiveAutonomy>(),
    label: z.string(),
    settings: z.array(autonomySettingSchema),
    editable: z.looseObject({ scope: autonomyScopeSchema, scopeId: idSchema, levels: z.array(autonomyLevelSchema), canSetForEveryone: z.boolean(), personal: z.boolean() }).nullable(),
  }),
);

export const autonomyUpdateResponseSchema = conforms<{ setting: AutonomySetting | null; view: AutonomyView }>()(z.looseObject({ setting: autonomySettingSchema.nullable(), view: autonomyViewSchema }));

const autoDecisionEntrySchema = conforms<AutoDecisionEntry>()(
  z.looseObject({
    approvalId: idSchema,
    runId: idSchema,
    agentId: idSchema,
    agentName: z.string(),
    title: z.string(),
    tool: z.string().nullable(),
    decidedAt: isoDateSchema,
    via: tolerantEnum(['rule', 'autonomy'], 'rule'),
    reason: z.string(),
    level: tolerantEnum(['auto', 'full'], null).nullable(),
    source: z.string().nullable(),
    ruleId: nullableId,
    projectId: nullableId,
  }),
);

export const autoDecisionsResponseSchema = conforms<AutoDecisionsResponse>()(
  z.looseObject({ entries: z.array(autoDecisionEntrySchema), today: z.looseObject({ count: z.number(), since: isoDateSchema, timeZone: z.string() }) }),
);
