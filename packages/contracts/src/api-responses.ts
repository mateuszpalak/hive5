import { z } from 'zod';
import { agentPendingAccessSchema } from './agent-pending-access.ts';
import { reviewerSpecsSchema } from './code-review.ts';
import { AGENT_NETWORK_MODES, type AgentNetworkSetting, type AgentRunNetwork } from './agent-network.ts';
import type { AuthConfigResponse, MeResponse } from './api.ts';
import type { Actor, OrgWithRole, User } from './identity.ts';
import { RUN_STATUSES, type AgentRunContext, type AgentRunEvent, type RunProvenance, type TokenUsage } from './runs.ts';
import type { Attachment, Mention, Message, Reaction, Channel } from './chat.ts';
import type { JsonObject } from './primitives.ts';
import type { KnowledgeScopeRef, AgentInvocationPolicy } from './agents.ts';
import type { ProviderLimits } from './providers.ts';
import type { UserSettings } from './user-settings.ts';
import type { AgentApproval, AgentApprovalChatRef, AgentDetails, AgentRunDetails, PersistedRunEvent } from './modules.ts';
import type { AgentGuardSettings, UsageTotals } from './agents-v3.ts';
import type { ApprovalRisk } from './approval-risk.ts';
import type { StopRuleRef } from './stop-rules.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { ChatLastMessage } from './chat-sidebar.ts';
import type { RunPayer, RunPayerRule } from './payer.ts';
import type { Handoff, HandoffSource, HandoffStatus, TeamLimitsResponse, TeamMemberLimits, TeamSettings } from './team.ts';
import { conforms, droppable, idSchema, isoDateSchema, knownKindArray, tolerantEnum, unvalidatedObject } from './wire-schema.ts';

function exhaustive<U extends string>() {
  return <const L extends readonly [U, ...U[]]>(list: L & ([Exclude<U, L[number]>] extends [never] ? unknown : { missing: Exclude<U, L[number]> })): L => list;
}

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();

export const userSchema = conforms<User>()(
  z.looseObject({
    id: idSchema,
    email: z.string().max(320),
    name: z.string().max(500),
    avatarUrl: z.string().max(4000).nullable(),
    createdAt: isoDateSchema,
    title: z.string().max(500).optional(),
    timezone: z.string().max(64).nullable().optional(),
    statusEmoji: z.string().max(64).nullable().optional(),
    statusText: z.string().max(500).optional(),
    statusExpiresAt: nullableDate.optional(),
    avatarCustom: z.boolean().optional(),
  }),
);

export const orgWithRoleSchema = conforms<OrgWithRole>()(
  z.looseObject({
    id: idSchema,
    name: z.string().max(500),
    slug: z.string().max(200),
    createdAt: isoDateSchema,
    role: tolerantEnum(['member', 'admin', 'owner'], 'member'),
  }),
);

export const meResponseSchema = conforms<MeResponse>()(
  z.looseObject({
    user: userSchema,
    orgs: z.array(orgWithRoleSchema).max(1000),
    settings: unvalidatedObject<UserSettings>(),
  }),
);

export const authConfigResponseSchema = conforms<AuthConfigResponse>()(
  z.looseObject({
    google: z.boolean(),
    devLogin: z.boolean(),
    password: z.boolean().default(false),
    signup: z.boolean().default(false),
    version: z.string().max(80),
  }),
);

const memberKind = tolerantEnum(['user', 'agent'], 'user');

export const mentionSchema = conforms<Mention>()(z.looseObject({ kind: memberKind, id: idSchema, auto: z.boolean().optional() }));

export const reactionSchema = conforms<Reaction>()(z.looseObject({ emoji: z.string().max(64), userIds: z.array(idSchema) }));

export const attachmentSchema = conforms<Attachment>()(
  z.looseObject({
    id: idSchema,
    name: z.string().max(1000),
    mimeType: z.string().max(255),
    size: z.number().nonnegative(),
    url: z.string().max(4000),
    sha256: z.string().max(128).nullable().optional(),
    width: z.number().nullable().optional(),
    height: z.number().nullable().optional(),
    thumbnailUrl: z.string().max(4000).nullable().optional(),
  }),
);

export const actorSchema = z
  .looseObject({ kind: z.string().max(40), id: idSchema.optional() })
  .transform((a): Actor => ((a.kind === 'user' || a.kind === 'agent') && a.id ? { kind: a.kind, id: a.id } : { kind: 'system' }));

const messageShape = {
  id: idSchema,
  channelId: idSchema,
  threadId: nullableId,
  author: actorSchema,
  body: z.string(),
  mentions: z.array(mentionSchema),
  reactions: z.array(reactionSchema),
  attachments: z.array(attachmentSchema),
  replyCount: z.number().int().nonnegative(),
  metadata: unvalidatedObject<JsonObject>(),
  editedAt: nullableDate,
  deletedAt: nullableDate,
  createdAt: isoDateSchema,
  alsoSentToChannel: z.boolean().optional(),
  conversationId: nullableId.optional(),
};

export const messageSchema = conforms<Message>()(z.looseObject(messageShape));

export type ChatMessageView = Message & { lastReplyAt?: string | null };

export const chatMessageSchema = conforms<ChatMessageView>()(z.looseObject({ ...messageShape, lastReplyAt: nullableDate.optional() }));

export type ChatChannelMemberRole = 'owner' | 'member';

export interface ChatChannelView extends Channel {
  isDefault: boolean;
  isMember: boolean;
  myRole: ChatChannelMemberRole | null;
  lastReadAt: string | null;
  unread: number;
  mentions: number;
  lastMessageAt: string | null;
  memberCount: number;
  members?: Mention[];
  notificationLevel?: 'all' | 'mentions' | 'none';
  notificationLevelExplicit?: boolean;
  lastMessage?: ChatLastMessage | null;
}

export const chatChannelSchema = conforms<ChatChannelView>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    projectId: nullableId,
    kind: tolerantEnum(['public', 'private', 'dm', 'group_dm'], 'private'),
    name: z.string().max(500),
    topic: z.string().max(4000),
    createdBy: idSchema,
    createdAt: isoDateSchema,
    archivedAt: nullableDate,
    ephemeral: z.boolean().optional(),
    ttlDays: z.number().nullable().optional(),
    expiresAt: nullableDate.optional(),
    lastActivityAt: nullableDate.optional(),
    archiveReason: tolerantEnum(['manual', 'ttl'], 'manual').nullable().optional(),
    templateSlug: z.string().max(200).nullable().optional(),
    isDefault: z.boolean(),
    isMember: z.boolean(),
    myRole: tolerantEnum(['owner', 'member'], 'member').nullable(),
    lastReadAt: nullableDate,
    unread: z.number().int().nonnegative(),
    mentions: z.number().int().nonnegative(),
    lastMessageAt: nullableDate,
    memberCount: z.number().int().nonnegative(),
    members: z.array(mentionSchema).optional(),
    notificationLevel: tolerantEnum(['all', 'mentions', 'none'], 'mentions').optional(),
    notificationLevelExplicit: z.boolean().optional(),
    lastMessage: droppable(
      z
        .looseObject({
          id: idSchema,
          author: actorSchema,
          text: z.string().max(2000),
          attachments: z.number().int().nonnegative(),
          createdAt: isoDateSchema,
        })
        .nullable(),
    ),
  }),
);

export interface ChatChannelsResponse {
  channels: ChatChannelView[];
}
export const chatChannelsResponseSchema = conforms<ChatChannelsResponse>()(z.looseObject({ channels: z.array(chatChannelSchema) }));

export interface ChatMessagesPage {
  messages: ChatMessageView[];
  hasMore: boolean;
}
export const chatMessagesPageSchema = conforms<ChatMessagesPage>()(z.looseObject({ messages: z.array(chatMessageSchema), hasMore: z.boolean() }));

export const statusLineSchema = conforms<AgentStatusLine>()(
  z.looseObject({ emoji: z.string().max(64).nullable(), text: z.string().max(1000), expiresAt: nullableDate, setAt: isoDateSchema, runId: nullableId }),
);

const networkModeSchema = tolerantEnum(AGENT_NETWORK_MODES, 'none');
const agentNetworkWireSchema = conforms<AgentNetworkSetting>()(z.object({ mode: networkModeSchema, extraDomains: z.array(z.string().max(260)).max(200) }));
const runNetworkWireSchema = conforms<AgentRunNetwork>()(
  z.object({
    requested: networkModeSchema,
    access: networkModeSchema,
    restricted: z.boolean(),
    entries: z.number().int().nonnegative(),
    downgraded: tolerantEnum(['extra_domains_not_permitted', 'full_access_not_permitted'], 'extra_domains_not_permitted').nullable(),
    forced: z.boolean().optional(),
  }),
);

export const agentDetailsSchema = conforms<AgentDetails>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    slug: z.string().max(200),
    name: z.string().max(500),
    avatar: z.string().max(4000).nullable(),
    role: z.string(),
    description: z.string(),
    persona: z.string(),
    instructions: z.string(),
    model: z.string().max(200),
    provider: z.string().max(200),
    skills: z.array(z.string().max(200)),
    apps: z.array(z.string().max(200)),
    permissions: tolerantEnum(['read_only', 'ask_first', 'full'], 'read_only'),
    knowledgeScope: unvalidatedObject<KnowledgeScopeRef>(),
    authorId: nullableId,
    version: z.string().max(80),
    source: tolerantEnum(['marketplace', 'custom'], 'custom'),
    status: tolerantEnum(['working', 'blocked', 'done', 'idle'], 'idle'),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    ownerId: nullableId.optional(),
    invocationPolicy: droppable(unvalidatedObject<AgentInvocationPolicy>()),
    disabledAt: nullableDate.optional(),
    statusLine: droppable(statusLineSchema.nullable()),
    traits: z.array(z.string().max(200)),
    runnerTarget: z.string().max(200),
    sourceSlug: z.string().max(200).nullable(),
    statusReason: z.string().max(4000).nullable(),
    statusRunId: nullableId,
    turn: z.number().int(),
    lastRunAt: nullableDate,
    archivedAt: nullableDate,
    guards: droppable(unvalidatedObject<AgentGuardSettings>()),
    usage30d: droppable(unvalidatedObject<UsageTotals>().nullable()),
    planFirst: z.boolean().optional(),
    reviewModels: droppable(reviewerSpecsSchema.nullable()),
    network: droppable(agentNetworkWireSchema),
    pendingAccess: droppable(agentPendingAccessSchema.nullable()),
  }),
);

export interface AgentsResponse {
  agents: AgentDetails[];
}
export const agentsResponseSchema = conforms<AgentsResponse>()(z.looseObject({ agents: z.array(agentDetailsSchema) }));

export interface AgentResponse {
  agent: AgentDetails;
}
export const agentResponseSchema = conforms<AgentResponse>()(z.looseObject({ agent: agentDetailsSchema }));

export const runPayerSchema = conforms<RunPayer>()(
  z.looseObject({ userId: idSchema, name: z.string().max(500).nullable(), rule: z.enum(exhaustive<RunPayerRule>()(['caller', 'handoff', 'workflow', 'automation_owner'])) }),
);

export const agentRunDetailsSchema = conforms<AgentRunDetails>()(
  z.looseObject({
    id: idSchema,
    agentId: idSchema,
    orgId: idSchema,
    actingUserId: idSchema,
    executorUserId: nullableId.optional(),
    status: tolerantEnum(RUN_STATUSES, 'running'),
    prompt: z.string(),
    context: unvalidatedObject<AgentRunContext>(),
    result: z.string().nullable(),
    error: z.string().nullable(),
    usage: unvalidatedObject<TokenUsage>().nullable(),
    startedAt: isoDateSchema,
    finishedAt: nullableDate,
    provenance: droppable(unvalidatedObject<RunProvenance>().nullable()),
    payer: droppable(runPayerSchema),
    provider: z.string().max(200),
    model: z.string().max(200).nullable(),
    runner: z.string().max(200),
    cwd: z.string().max(4000).nullable(),
    branch: z.string().max(255).nullable().optional(),
    repoName: z.string().max(500).nullable().optional(),
    eventCount: z.number().int().nonnegative(),
    runtime: tolerantEnum(['sdk', 'core', 'device'], null).nullable().optional(),
    sandbox: tolerantEnum(['none', 'bwrap', 'seatbelt'], null).nullable().optional(),
    network: droppable(runNetworkWireSchema.nullable()),
    planPhase: tolerantEnum(['planning', 'approved'], 'planning').nullable().optional(),
    runnerWaitUntil: nullableDate.optional(),
    runnerWaitReason: tolerantEnum(['offline', 'busy'], 'offline').nullable().optional(),
    queuePosition: z.number().int().positive().nullable().optional(),
    projectId: nullableId.optional(),
    privateView: tolerantEnum(['usage', 'status'], 'status').optional(),
  }),
);

export interface AgentRunsResponse {
  runs: AgentRunDetails[];
}
export const agentRunsResponseSchema = conforms<AgentRunsResponse>()(z.looseObject({ runs: z.array(agentRunDetailsSchema) }));

export interface AgentDetailResponse {
  agent: AgentDetails;
  runs: AgentRunDetails[];
}
export const agentDetailResponseSchema = conforms<AgentDetailResponse>()(z.looseObject({ agent: agentDetailsSchema, runs: z.array(agentRunDetailsSchema) }));

export interface AgentRunResponse {
  run: AgentRunDetails;
}
export const agentRunResponseSchema = conforms<AgentRunResponse>()(z.looseObject({ run: agentRunDetailsSchema }));

export const AGENT_RUN_EVENT_TYPES = exhaustive<AgentRunEvent['type']>()([
  'status',
  'text_delta',
  'message',
  'thinking',
  'tool_use',
  'tool_result',
  'approval_request',
  'approval_auto',
  'usage',
  'rate_limit',
  'user_message',
  'error',
  'guard',
  'done',
]);

const persistedRunEventSchema = conforms<PersistedRunEvent>()(
  z.looseObject({
    seq: z.number().int(),
    type: z.enum(AGENT_RUN_EVENT_TYPES),
    data: unvalidatedObject<AgentRunEvent>(),
    createdAt: isoDateSchema,
  }),
);

const approvalChatRefSchema = conforms<AgentApprovalChatRef>()(z.looseObject({ channelId: idSchema, threadId: nullableId, triggerMessageId: nullableId, conversationId: nullableId }));

export const agentApprovalSchema = conforms<AgentApproval>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    agentId: idSchema,
    orgId: idSchema,
    actingUserId: idSchema,
    kind: tolerantEnum(['tool', 'request'], 'request'),
    title: z.string(),
    detail: z.string(),
    tool: z.string().max(500).nullable(),
    input: z.unknown(),
    status: tolerantEnum(['pending', 'approved', 'rejected', 'cancelled'], 'cancelled'),
    decidedBy: nullableId,
    comment: z.string().nullable(),
    createdAt: isoDateSchema,
    decidedAt: nullableDate,
    risk: droppable(unvalidatedObject<ApprovalRisk>()),
    chat: droppable(approvalChatRefSchema),
    ruleId: nullableId.optional(),
    autonomyLevel: z.enum(['auto', 'full']).nullable().optional(),
    stopRule: droppable(unvalidatedObject<StopRuleRef>()),
  }),
);

export interface AgentApprovalsResponse {
  approvals: AgentApproval[];
}
export const agentApprovalsResponseSchema = conforms<AgentApprovalsResponse>()(z.looseObject({ approvals: z.array(agentApprovalSchema) }));

export interface AgentRunDetailResponse {
  run: AgentRunDetails;
  agent: AgentDetails | null;
  events: PersistedRunEvent[];
  approvals: AgentApproval[];
  live: boolean;
  restrictions?: string[];
  worktree?: boolean;
  noRepository?: boolean;
}
export const agentRunDetailResponseSchema = conforms<AgentRunDetailResponse>()(
  z.looseObject({
    run: agentRunDetailsSchema,
    agent: agentDetailsSchema.nullable(),
    events: knownKindArray(persistedRunEventSchema, 'type', AGENT_RUN_EVENT_TYPES),
    approvals: z.array(agentApprovalSchema),
    live: z.boolean(),
    restrictions: z.array(z.string().max(1000)).optional(),
    worktree: z.boolean().optional(),
    noRepository: z.boolean().optional(),
  }),
);

export const teamSettingsSchema = conforms<TeamSettings>()(
  z.looseObject({
    visibility: tolerantEnum(['nobody', 'selected', 'org'], 'nobody'),
    selectedUserIds: z.array(idSchema),
    acceptsRequests: z.boolean(),
    autoAcceptFrom: z.array(idSchema),
    autoAcceptMinFree5h: z.number().nullable(),
    autoAcceptMaxTurns: z.number().nullable(),
    defaultRunner: z.string().max(200),
  }),
);

export interface TeamSettingsResponse {
  settings: TeamSettings;
}
export const teamSettingsResponseSchema = conforms<TeamSettingsResponse>()(z.looseObject({ settings: teamSettingsSchema }));

const limitWindowSchema = z.looseObject({ usedPercent: z.number().nullable(), resetsAt: nullableDate });

const teamMemberLimitsSchema = conforms<TeamMemberLimits>()(
  z.looseObject({
    userId: idSchema,
    name: z.string().max(500),
    email: z.string().max(320),
    avatarUrl: z.string().max(4000).nullable(),
    me: z.boolean(),
    limits: unvalidatedObject<ProviderLimits>().nullable(),
    fiveHour: limitWindowSchema.nullable(),
    sevenDay: limitWindowSchema.nullable(),
    available: z.number().nullable(),
    acceptsRequests: z.boolean(),
    autoAcceptsViewer: z.boolean(),
    devices: z.array(z.looseObject({ id: idSchema, name: z.string().max(500), online: z.boolean() })),
    online: z.boolean(),
  }),
);

export const teamLimitsResponseSchema = conforms<TeamLimitsResponse>()(z.looseObject({ members: z.array(teamMemberLimitsSchema), suggestedUserId: nullableId }));

export const HANDOFF_STATUSES = exhaustive<HandoffStatus>()(['pending', 'accepted', 'running', 'done', 'failed', 'rejected', 'cancelled', 'expired']);

export const handoffSchema = conforms<Handoff>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    requesterId: idSchema,
    requesterName: z.string().max(500),
    executorId: idSchema,
    executorName: z.string().max(500),
    agentId: nullableId,
    agentName: z.string().max(500).nullable(),
    prompt: z.string(),
    source: unvalidatedObject<HandoffSource>(),
    estimate: z.string(),
    maxTurns: z.number().nullable(),
    maxMinutes: z.number().nullable(),
    runnerTarget: z.string().max(200).nullable(),
    status: tolerantEnum(HANDOFF_STATUSES, 'expired'),
    autoAccepted: z.boolean(),
    comment: z.string().nullable(),
    runId: nullableId,
    usage: unvalidatedObject<NonNullable<Handoff['usage']>>().nullable(),
    createdAt: isoDateSchema,
    decidedAt: nullableDate,
    finishedAt: nullableDate,
    expiresAt: isoDateSchema,
  }),
);

export interface HandoffsResponse {
  handoffs: Handoff[];
}
export const handoffsResponseSchema = conforms<HandoffsResponse>()(z.looseObject({ handoffs: z.array(handoffSchema) }));

export interface HandoffResponse {
  handoff: Handoff;
}
export const handoffResponseSchema = conforms<HandoffResponse>()(z.looseObject({ handoff: handoffSchema }));
