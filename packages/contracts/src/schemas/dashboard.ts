import { z } from 'zod';
import type { UsageTotals } from '../agents-v3.ts';
import {
  type ConversationResponse,
  type DashboardActivityItem,
  type DashboardCounters,
  type DashboardData,
  type DashboardDecision,
  type DashboardSettings,
  type DashboardUsageResponse,
  type RemindersWidgetResponse,
} from '../dashboard.ts';
import { INBOX_FILTERS, INBOX_ITEM_KINDS, type InboxCountResponse, type InboxItem, type InboxReplyTarget, type InboxResponse } from '../inbox.ts';
import type { Id } from '../primitives.ts';
import type { ProviderLimits } from '../providers.ts';
import { REMINDER_STATUSES, type Reminder } from '../reminders.ts';
import { conforms, idSchema, isoDateSchema, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableDate = isoDateSchema.nullable();
const nullableId = idSchema.nullable();
const count = z.number().catch(0);
const stringMap = z.record(z.string(), z.string()).catch({});
const authorKind = tolerantEnum(['user', 'agent', 'system'], 'system');

const DECISION_KINDS = [
  'workflow_gate',
  'workflow_review',
  'workflow_blocked',
  'deploy_regression',
  'human_task',
  'tool_approval',
  'handoff',
  'mention',
  'dm',
  'instructions_proposal',
  'limit_pause',
  'chain_brake',
  'choice',
  'plan',
  'flow_budget',
  'pr_fix',
  'work_stream',
  'result_review',
] as const satisfies readonly DashboardDecision['kind'][];

const ACTIVITY_KINDS = ['deploy', 'workflow_finished', 'agent_finished', 'artifact', 'knowledge', 'task_done', 'handoff'] as const satisfies readonly DashboardActivityItem['kind'][];

const usageTotalsSchema = conforms<UsageTotals>()(
  z.looseObject({
    turns: count,
    inputTokens: count,
    outputTokens: count,
    cacheReadTokens: count,
    cacheWriteTokens: count,
    costUsd: count,
    costPartial: z.boolean().catch(false),
  }),
);

const decisionSchema = conforms<DashboardDecision>()(
  z.looseObject({
    key: z.string(),
    kind: z.enum(DECISION_KINDS),
    title: z.string(),
    detail: z.string().optional(),
    link: z.string(),
    createdAt: isoDateSchema,
    projectId: nullableId.optional(),
    ref: stringMap,
    from: z.string().optional(),
    blocks: z.number().optional().catch(undefined),
  }),
);

const activitySchema = conforms<DashboardActivityItem>()(
  z.looseObject({
    key: z.string(),
    kind: z.enum(ACTIVITY_KINDS),
    title: z.string(),
    detail: z.string().optional(),
    link: z.string(),
    at: isoDateSchema,
    status: tolerantEnum(['succeeded', 'failed', 'cancelled', 'info'], 'info').optional(),
    projectId: nullableId.optional(),
  }),
);

const section = <S extends z.ZodType>(schema: S) => schema.nullable().catch(null);

const countersSchema = conforms<DashboardCounters>()(
  z.looseObject({
    errors: section(z.looseObject({ open: count, perDay: z.array(z.number()).catch([]) })),
    tasks: section(
      z.looseObject({
        columns: z.array(z.looseObject({ key: z.string(), label: z.string() })),
        mine: z.record(z.string(), z.number()),
        team: z.record(z.string(), z.number()),
      }),
    ),
    reviews: section(z.looseObject({ pullRequests: count, tasksInReview: count })),
    workflows: section(z.looseObject({ running: count, blocked: count, failed: count })),
    agents: section(
      z.looseObject({
        working: count,
        blocked: count,
        items: z.array(z.looseObject({ id: idSchema, name: z.string(), status: tolerantEnum(['working', 'blocked'], 'working'), runId: nullableId })),
      }),
    ),
    automations: section(z.looseObject({ failing: count, items: z.array(z.looseObject({ id: idSchema, name: z.string(), error: z.string().nullable(), at: nullableDate })) })),
    devices: section(z.looseObject({ online: count, total: count })),
    usage: section(z.looseObject({ today: usageTotalsSchema, last7Days: usageTotalsSchema, scope: tolerantEnum(['mine', 'org'], 'mine') })).optional(),
    reminders: section(z.looseObject({ due: count, next: nullableDate })).optional(),
    autoDecided: section(z.looseObject({ today: count, since: isoDateSchema })).optional(),
    agentDecisions: section(z.looseObject({ unreviewed: count, today: count, latestRunId: nullableId })).optional(),
  }),
);

export const dashboardDataSchema = conforms<DashboardData>()(
  z.looseObject({
    decisions: knownKindArray(decisionSchema, 'kind', DECISION_KINDS),
    counters: countersSchema,
    activity: knownKindArray(activitySchema, 'kind', ACTIVITY_KINDS),
    limits: unvalidatedObject<ProviderLimits>().nullable().catch(null),
    teamLimits: section(z.looseObject({ visible: count, available: z.number().nullable() })),
    unavailable: z.array(z.string()).catch([]),
    generatedAt: isoDateSchema,
  }),
);

const replySchema = conforms<InboxReplyTarget>()(
  z
    .discriminatedUnion('kind', [
      z.looseObject({ kind: z.literal('message'), channelId: idSchema, threadId: nullableId }),
      z.looseObject({ kind: z.literal('decision'), ref: stringMap }),
      z.looseObject({ kind: z.literal('none') }),
    ])
    .catch({ kind: 'none' }),
);

const inboxItemSchema = conforms<InboxItem>()(
  z.looseObject({
    id: z.string(),
    conversationId: z.string(),
    kind: z.enum(INBOX_ITEM_KINDS),
    tags: z.array(z.string()).transform((tags) => INBOX_FILTERS.filter((f) => tags.includes(f))),
    title: z.string(),
    preview: z.string(),
    link: z.string(),
    at: isoDateSchema,
    unread: z.boolean(),
    needsAction: z.boolean(),
    projectId: nullableId,
    channelId: nullableId.optional(),
    threadId: nullableId.optional(),
    messageId: nullableId.optional(),
    from: z.looseObject({ kind: authorKind, id: idSchema.optional(), name: z.string() }).nullable().optional(),
    reply: replySchema,
    ref: z.record(z.string(), z.string()).optional(),
  }),
);

export const inboxResponseSchema = conforms<InboxResponse>()(
  z.looseObject({
    items: knownKindArray(inboxItemSchema, 'kind', INBOX_ITEM_KINDS),
    counts: z.record(z.string(), z.number()).transform((c): InboxResponse['counts'] => Object.fromEntries(INBOX_FILTERS.flatMap((f) => (c[f] === undefined ? [] : [[f, c[f]]])))),
    nextBefore: nullableDate,
    unavailable: z.array(z.string()).catch([]),
  }),
);

export const inboxCountResponseSchema = conforms<InboxCountResponse>()(z.looseObject({ count, unread: count, needsAction: count }));

export const inboxReadAllResponseSchema = conforms<{ marked: number }>()(z.looseObject({ marked: count }));

export const conversationResponseSchema = conforms<ConversationResponse>()(
  z.looseObject({
    channel: z.looseObject({ id: idSchema, name: z.string(), kind: z.string(), projectId: nullableId }),
    threadId: nullableId,
    canWrite: z.boolean(),
    messages: z.array(
      z.looseObject({
        id: idSchema,
        threadId: nullableId,
        author: z.looseObject({ kind: authorKind, id: nullableId, name: z.string() }),
        body: z.string(),
        createdAt: isoDateSchema,
        replyCount: count,
      }),
    ),
    draft: z.string().catch(''),
  }),
);

const reminderSchema = conforms<Reminder>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    userId: idSchema,
    target: z
      .discriminatedUnion('kind', [z.looseObject({ kind: z.literal('message'), channelId: idSchema, messageId: idSchema, threadId: nullableId }), z.looseObject({ kind: z.literal('note') })])
      .catch({ kind: 'note' }),
    note: z.string(),
    remindAt: isoDateSchema,
    status: tolerantEnum(REMINDER_STATUSES, 'pending'),
    snoozeCount: count,
    firedAt: nullableDate,
    completedAt: nullableDate,
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    preview: z.looseObject({ channelName: z.string(), authorName: z.string(), excerpt: z.string(), link: z.string() }).nullable().optional().catch(null),
  }),
);

export const remindersWidgetResponseSchema = conforms<RemindersWidgetResponse>()(
  z.looseObject({ due: z.array(reminderSchema), upcoming: z.array(reminderSchema), source: tolerantEnum(['service', 'mirror'], 'service') }),
);

const perAgent = z.array(z.looseObject({ agentId: idSchema, name: z.string(), totals: usageTotalsSchema }));

export const dashboardUsageResponseSchema = conforms<DashboardUsageResponse>()(
  z.looseObject({
    scope: tolerantEnum(['mine', 'org'], 'mine'),
    source: tolerantEnum(['service', 'turns', 'runs'], 'runs'),
    today: z.looseObject({ totals: usageTotalsSchema, perAgent }),
    last7Days: z.looseObject({ totals: usageTotalsSchema, perAgent, perDay: z.array(z.looseObject({ day: z.string(), totals: usageTotalsSchema })) }),
    from: isoDateSchema,
    generatedAt: isoDateSchema,
  }),
);

export const openedDmResponseSchema = conforms<{ channel: { id: Id } }>()(z.looseObject({ channel: z.looseObject({ id: idSchema }) }));
export const openedConversationResponseSchema = conforms<{ conversation: { id: Id } }>()(z.looseObject({ conversation: z.looseObject({ id: idSchema }) }));
export const sentMessageResponseSchema = conforms<{ message: { id: Id } }>()(z.looseObject({ message: z.looseObject({ id: idSchema }) }));

const dashboardWidgetSchema = z.object({ id: z.string().min(1).max(64), visible: z.boolean() });
const dashboardFields = {
  widgets: z.array(dashboardWidgetSchema).max(100),
  recapSeenAt: z.record(idSchema, isoDateSchema),
  askAgentId: z.record(idSchema, idSchema),
};
export const MAX_DASHBOARD_SETTINGS_CHARS = 64_000;

export const dashboardSettingsSchema = conforms<DashboardSettings>()(
  z.object({
    widgets: dashboardFields.widgets.optional().catch(undefined),
    recapSeenAt: dashboardFields.recapSeenAt.optional().catch(undefined),
    askAgentId: dashboardFields.askAgentId.optional().catch(undefined),
  }),
);

export const dashboardSettingsWriteSchema = z
  .looseObject({ widgets: dashboardFields.widgets.optional(), recapSeenAt: dashboardFields.recapSeenAt.optional(), askAgentId: dashboardFields.askAgentId.optional() })
  .refine((v) => JSON.stringify(v).length <= MAX_DASHBOARD_SETTINGS_CHARS, 'The dashboard settings are too large');
