import { z } from 'zod';
import type { AgentApproval, AgentsRuntimeResponse, ProviderInfo } from '../modules.ts';
import type { ProviderAccountStatus, ProviderDeviceLogin, ProviderLimits, ProviderLimitsOrigin, ProviderLoginStart } from '../providers.ts';
import type { AgentActivityRow, AgentRunWorkSummary, AgentTurnUsage, UsageReport, UsageTotals } from '../agents-v3.ts';
import type { RunPayer } from '../payer.ts';
import type { RunReviewLine } from '../code-review-view.ts';
import type { ServerMessage } from '../server-messages.ts';
import type { AgentPermissionRule } from '../permission-rules.ts';
import { PERMISSION_RULE_KINDS } from '../permission-rules.ts';
import { RUN_TRIGGER_KINDS } from '../runs.ts';
import { agentApprovalSchema, runPayerSchema } from '../api-responses.ts';
import { RUN_STATUSES } from '../runs.ts';
import { conforms, droppable, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export interface PickerOption {
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  installed: boolean;
  version: string | null;
}

export interface AgentOptionsResponse {
  skills: PickerOption[];
  apps: PickerOption[];
  providers: ProviderInfo[];
}

export interface AgentUsageRun {
  runId: string;
  prompt: string;
  status: string;
  startedAt: string;
  trigger: string | null;
  private?: boolean;
  payer?: RunPayer;
  totals: UsageTotals;
}

export interface AgentUsageResponse extends UsageReport {
  perRun: AgentUsageRun[];
}

export interface RunUsageResponse {
  totals: UsageTotals;
  turns: AgentTurnUsage[];
}

export interface ServerLoginsCount {
  provider: string;
  members: number;
}

export type ApprovalLessonScope = 'shared' | 'suggested';

export interface ApprovalDecisionResponse {
  approval: AgentApproval;
  lesson: ApprovalLessonScope | null;
  rule?: AgentPermissionRule;
}

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();

const pickerOptionSchema = conforms<PickerOption>()(
  z.looseObject({ slug: z.string(), name: z.string(), description: z.string(), icon: z.string().nullable(), installed: z.boolean(), version: z.string().nullable() }),
);

export const providerInfoSchema = conforms<ProviderInfo>()(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    latestVersion: z.string(),
    versions: z.array(z.string()),
    updateAvailable: z.boolean(),
    available: z.boolean(),
    status: tolerantEnum(['stable', 'experimental', 'coming_soon'], 'experimental'),
    login: tolerantEnum(['cli_code', 'device_code', 'api_key', 'oauth', 'none'], 'none'),
    models: z.array(z.looseObject({ id: z.string(), label: z.string() })),
    changelog: z.array(z.looseObject({ version: z.string(), date: z.string().optional(), notes: z.string() })),
    installed: z.boolean().optional(),
    icon: z.string().nullable().optional(),
    planMode: z.boolean().optional(),
  }),
);

export const providersResponseSchema = conforms<{ providers: ProviderInfo[] }>()(z.looseObject({ providers: z.array(providerInfoSchema) }));
export const providerResponseSchema = conforms<{ provider: ProviderInfo }>()(z.looseObject({ provider: providerInfoSchema }));

export const agentOptionsResponseSchema = conforms<AgentOptionsResponse>()(
  z.looseObject({ skills: z.array(pickerOptionSchema), apps: z.array(pickerOptionSchema), providers: z.array(providerInfoSchema) }),
);

const accountSchema = z.looseObject({ email: z.string().optional(), plan: z.string().optional(), organization: z.string().optional() });

const deviceLoginSchema = conforms<ProviderDeviceLogin>()(
  z.looseObject({
    deviceId: idSchema,
    name: z.string(),
    online: z.boolean(),
    loggedIn: z.boolean().nullable(),
    account: accountSchema.optional(),
    error: z.string().optional(),
    checkedAt: nullableDate,
  }),
);

export const providerAccountStatusSchema = conforms<ProviderAccountStatus>()(
  z.looseObject({
    provider: z.string(),
    connected: z.boolean(),
    account: accountSchema.optional(),
    pendingLogin: z.boolean().optional(),
    error: z.string().optional(),
    checkedAt: isoDateSchema,
    source: tolerantEnum(['server', 'devices'], 'server').optional(),
    devices: droppable(z.array(deviceLoginSchema)),
    serverLogin: droppable(z.looseObject({ stored: z.boolean(), allowed: z.boolean() })),
  }),
);

export const providerStatusResponseSchema = conforms<{ status: ProviderAccountStatus }>()(z.looseObject({ status: providerAccountStatusSchema }));

export const providerLimitsWireSchema = conforms<ProviderLimits>()(
  z.looseObject({
    provider: z.string(),
    windows: z.array(z.looseObject({ id: z.string(), label: z.string(), usedPercent: z.number().nullable(), resetsAt: nullableDate, fetchedAt: isoDateSchema.optional() })),
    fetchedAt: isoDateSchema,
    stale: z.boolean(),
    origin: droppable(unvalidatedObject<ProviderLimitsOrigin>()),
  }),
);

export const providerLimitsResponseSchema = conforms<{ limits: ProviderLimits }>()(z.looseObject({ limits: providerLimitsWireSchema }));

export const providerLoginStartResponseSchema = conforms<{ login: ProviderLoginStart }>()(
  z.looseObject({
    login: z.looseObject({
      loginId: z.string(),
      url: z.string(),
      instructions: z.string().optional(),
      expiresAt: isoDateSchema,
      mode: tolerantEnum(['paste_code', 'device_code'], 'paste_code').optional(),
      userCode: z.string().optional(),
    }),
  }),
);

export const removeServerLoginResponseSchema = conforms<{ removed: boolean; status: ProviderAccountStatus }>()(z.looseObject({ removed: z.boolean(), status: providerAccountStatusSchema }));

const serverLoginsCountSchema = conforms<ServerLoginsCount>()(z.looseObject({ provider: z.string(), members: z.number() }));

export const serverLoginsResponseSchema = conforms<{ serverLogins: ServerLoginsCount[] }>()(z.looseObject({ serverLogins: z.array(serverLoginsCountSchema) }));

export const removeServerLoginsResponseSchema = conforms<{ removed: number; serverLogins: ServerLoginsCount[] }>()(
  z.looseObject({ removed: z.number(), serverLogins: z.array(serverLoginsCountSchema) }),
);

export const agentsRuntimeResponseSchema = conforms<AgentsRuntimeResponse>()(
  z.looseObject({
    server: tolerantEnum(['core', 'sdk', 'unavailable', 'off'], 'unavailable'),
    sandbox: tolerantEnum(['none', 'bwrap', 'seatbelt'], 'none').optional(),
    serverAgents: z.boolean().optional(),
  }),
);

export const usageTotalsSchema = conforms<UsageTotals>()(
  z.looseObject({
    turns: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
    costUsd: z.number(),
    costPartial: z.boolean(),
  }),
);

const usageRunSchema = conforms<AgentUsageRun>()(
  z.looseObject({
    runId: idSchema,
    prompt: z.string(),
    status: z.string(),
    startedAt: isoDateSchema,
    trigger: z.string().nullable(),
    private: z.boolean().optional(),
    payer: droppable(runPayerSchema),
    totals: usageTotalsSchema,
  }),
);

export const agentUsageResponseSchema = conforms<AgentUsageResponse>()(
  z.looseObject({
    totals: usageTotalsSchema,
    perDay: z.array(z.looseObject({ day: z.string(), totals: usageTotalsSchema })),
    perAgent: z.array(z.looseObject({ agentId: idSchema, name: z.string(), totals: usageTotalsSchema })),
    perUser: z.array(z.looseObject({ userId: idSchema, name: z.string(), totals: usageTotalsSchema })),
    from: isoDateSchema,
    to: isoDateSchema,
    perRun: z.array(usageRunSchema),
  }),
);

const turnUsageSchema = conforms<AgentTurnUsage>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    agentId: idSchema,
    orgId: idSchema,
    userId: idSchema,
    turn: z.number(),
    provider: z.string(),
    model: z.string().nullable(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
    costUsd: z.number().nullable(),
    durationMs: z.number().nullable(),
    trigger: tolerantEnum(RUN_TRIGGER_KINDS, null).nullable(),
    workflowRunId: nullableId,
    createdAt: isoDateSchema,
  }),
);

export const runUsageResponseSchema = conforms<RunUsageResponse>()(z.looseObject({ totals: usageTotalsSchema, turns: z.array(turnUsageSchema) }));

const ACTIVITY_VERBS = ['read', 'searched', 'edited', 'created', 'deleted', 'ran', 'tested', 'fetched', 'called', 'delegated', 'asked', 'allowed', 'replied', 'thought', 'guarded', 'failed'] as const;

export const agentActivityRowSchema = conforms<AgentActivityRow>()(
  z.looseObject({
    id: z.string(),
    runId: idSchema,
    verb: tolerantEnum(ACTIVITY_VERBS, 'called'),
    object: z.string().nullable(),
    outcome: z.string().nullable(),
    objectI18n: droppable(unvalidatedObject<ServerMessage>()),
    outcomeI18n: droppable(unvalidatedObject<ServerMessage>()),
    status: tolerantEnum(['running', 'ok', 'error', 'blocked'], 'ok'),
    collapsedKind: tolerantEnum(['read', 'search'], null).nullable(),
    rawRef: z.looseObject({ fromSeq: z.number(), toSeq: z.number().nullable(), toolUseId: z.string().optional() }),
    detail: droppable(unvalidatedObject<NonNullable<AgentActivityRow['detail']>>()),
    startedAt: isoDateSchema,
    finishedAt: nullableDate,
  }),
);

export const runActivityResponseSchema = conforms<{ rows: AgentActivityRow[] }>()(z.looseObject({ rows: z.array(agentActivityRowSchema) }));

const workSummarySchema = conforms<AgentRunWorkSummary>()(
  z.looseObject({
    runId: idSchema,
    status: tolerantEnum(RUN_STATUSES, 'running'),
    startedAt: isoDateSchema,
    finishedAt: nullableDate,
    steps: z.number(),
    errors: z.number(),
    tools: z.array(z.looseObject({ key: z.string(), label: z.string(), count: z.number() })),
    current: agentActivityRowSchema.nullable(),
    single: agentActivityRowSchema.nullable(),
    review: droppable(unvalidatedObject<RunReviewLine>().nullable()),
    private: z.boolean().optional(),
  }),
);

export const runWorkSummariesResponseSchema = conforms<{ summaries: AgentRunWorkSummary[] }>()(z.looseObject({ summaries: z.array(workSummarySchema) }));

export const agentPermissionRuleSchema = conforms<AgentPermissionRule>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    kind: tolerantEnum(PERMISSION_RULE_KINDS, 'bash_exact'),
    pattern: z.string(),
    agentId: nullableId,
    projectId: nullableId,
    scope: tolerantEnum(['agent', 'project'], 'agent'),
    appliesToUserId: nullableId,
    createdBy: nullableId,
    createdAt: isoDateSchema,
    sourceApprovalId: nullableId,
    repoId: nullableId.optional(),
    useCount: z.number(),
    lastUsedAt: nullableDate,
    label: z.string().optional(),
    agentName: z.string().nullable().optional(),
    projectName: z.string().nullable().optional(),
    createdByName: z.string().nullable().optional(),
    appliesToName: z.string().nullable().optional(),
    repoName: z.string().nullable().optional(),
    repoSlug: z.string().nullable().optional(),
  }),
);

export const approvalDecisionResponseSchema = conforms<ApprovalDecisionResponse>()(
  z.looseObject({
    approval: agentApprovalSchema,
    lesson: tolerantEnum(['shared', 'suggested'], null).nullable(),
    rule: agentPermissionRuleSchema.optional(),
  }),
);
