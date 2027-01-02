import { z } from 'zod';
import type { Actor } from '../identity.ts';
import type { Id, IsoDate } from '../primitives.ts';
import type { Attachment, ChannelKind, ChatConversationImport, ChatConversationSummary, Reaction, Transcript } from '../chat.ts';
import type { ThreadSubscription, ThreadSubscriptionState } from '../chat-v3.ts';
import type { AgentStatusLine } from '../statuses.ts';
import type { DecisionTokenInfo } from '../decisions.ts';
import type { Reminder, ReminderTarget } from '../reminders.ts';
import type { RemoteAgentMentionable } from '../a2a.ts';
import type { Task } from '../tasks.ts';
import type { KnowledgeDoc } from '../knowledge.ts';
import type { AgentFeedbackRating, AgentFeedbackResult } from '../agent-learning.ts';
import {
  attachmentSchema,
  chatChannelSchema,
  chatMessageSchema,
  messageSchema,
  reactionSchema,
  statusLineSchema,
  type ChatChannelMemberRole,
  type ChatChannelView,
  type ChatMessageView,
} from '../api-responses.ts';
import { conforms, droppable, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const channelKind = tolerantEnum(['public', 'private', 'dm', 'group_dm'], 'private');
const count = z.number().int().nonnegative();

const listActorSchema = z
  .looseObject({ kind: z.string().max(40), id: z.string().max(200).nullable().optional() })
  .transform((a): Actor => ((a.kind === 'user' || a.kind === 'agent') && a.id ? { kind: a.kind, id: a.id } : { kind: 'system' }));

export interface ChatDirectoryUser {
  id: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  statusEmoji?: string | null;
  statusText?: string;
  statusExpiresAt?: IsoDate | null;
}

export interface ChatDirectoryAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
  skills?: string[];
  statusLine?: AgentStatusLine | null;
  createdAt?: IsoDate | null;
}

export interface ChatDirectory {
  users: ChatDirectoryUser[];
  agents: ChatDirectoryAgent[];
}

const directoryUserSchema = conforms<ChatDirectoryUser>()(
  z.looseObject({
    id: idSchema,
    name: z.string().max(500),
    email: z.string().max(320),
    avatarUrl: z.string().max(4000).nullable(),
    statusEmoji: z.string().max(64).nullable().optional(),
    statusText: z.string().max(500).optional(),
    statusExpiresAt: nullableDate.optional(),
  }),
);

const directoryAgentSchema = conforms<ChatDirectoryAgent>()(
  z.looseObject({
    id: idSchema,
    slug: z.string().max(200),
    name: z.string().max(500),
    avatar: z.string().max(4000).nullable(),
    role: z.string(),
    status: z.string().max(200),
    skills: z.array(z.string().max(200)).optional(),
    statusLine: droppable(statusLineSchema.nullable()),
    createdAt: nullableDate.optional(),
  }),
);

export const chatDirectoryResponseSchema = conforms<ChatDirectory>()(z.looseObject({ users: z.array(directoryUserSchema), agents: z.array(directoryAgentSchema) }));

export interface ChatRemoteAgentsResponse {
  remoteAgents: RemoteAgentMentionable[];
}
export const chatRemoteAgentsResponseSchema = conforms<ChatRemoteAgentsResponse>()(
  z.looseObject({
    remoteAgents: z.array(z.looseObject({ id: idSchema, slug: z.string().max(200), name: z.string().max(500), description: z.string() })),
  }),
);

export interface ChatChannelDetails {
  channel: ChatChannelView;
  canManage: boolean;
  canWrite: boolean;
}
export const chatChannelDetailsSchema = conforms<ChatChannelDetails>()(z.looseObject({ channel: chatChannelSchema, canManage: z.boolean(), canWrite: z.boolean() }));

export interface ChatChannelResponse {
  channel: ChatChannelView;
}
export const chatChannelResponseSchema = conforms<ChatChannelResponse>()(z.looseObject({ channel: chatChannelSchema }));

export interface ChatChannelMemberInfo {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatarUrl: string | null;
  role: ChatChannelMemberRole;
  joinedAt: IsoDate;
}
export interface ChatChannelMembersResponse {
  members: ChatChannelMemberInfo[];
}
export const chatChannelMembersResponseSchema = conforms<ChatChannelMembersResponse>()(
  z.looseObject({
    members: z.array(
      z.looseObject({
        kind: tolerantEnum(['user', 'agent'], 'user'),
        id: idSchema,
        name: z.string().max(500),
        avatarUrl: z.string().max(4000).nullable(),
        role: tolerantEnum(['owner', 'member'], 'member'),
        joinedAt: isoDateSchema,
      }),
    ),
  }),
);

export interface ChatReadState {
  unread: number;
  mentions: number;
  lastReadAt: IsoDate | null;
}
export const chatReadStateSchema = conforms<ChatReadState>()(z.looseObject({ unread: count, mentions: count, lastReadAt: nullableDate }));

export interface ChatMessageResponse {
  message: ChatMessageView;
}
export const chatMessageResponseSchema = conforms<ChatMessageResponse>()(z.looseObject({ message: chatMessageSchema }));

export interface ChatThreadSubscriptionInfo {
  state: ThreadSubscriptionState;
  explicit: boolean;
}
const threadSubscriptionState = tolerantEnum(['following', 'muted', 'none'], 'none');

export interface ChatThreadData {
  root: ChatMessageView;
  replies: ChatMessageView[];
  subscription?: ChatThreadSubscriptionInfo;
}
export const chatThreadSchema = conforms<ChatThreadData>()(
  z.looseObject({
    root: chatMessageSchema,
    replies: z.array(chatMessageSchema),
    subscription: droppable(z.looseObject({ state: threadSubscriptionState, explicit: z.boolean() })),
  }),
);

const transcriptSchema = conforms<Transcript>()(z.looseObject({ channelId: idSchema, threadId: nullableId, messages: z.array(messageSchema), markdown: z.string() }));

export interface ChatTranscriptResponse {
  transcript: Transcript;
}
export const chatTranscriptResponseSchema = conforms<ChatTranscriptResponse>()(z.looseObject({ transcript: transcriptSchema }));

export interface ChatReactionsResponse {
  reactions: Reaction[];
}
export const chatReactionsResponseSchema = conforms<ChatReactionsResponse>()(z.looseObject({ reactions: z.array(reactionSchema) }));

export interface ChatCancelResponse {
  cancelled: boolean;
}
export const chatCancelResponseSchema = conforms<ChatCancelResponse>()(z.looseObject({ cancelled: z.boolean() }));

export interface ChatChoiceAnswerResponse {
  message: ChatMessageView;
  reply: ChatMessageView | null;
}
export const chatChoiceAnswerResponseSchema = conforms<ChatChoiceAnswerResponse>()(z.looseObject({ message: chatMessageSchema, reply: chatMessageSchema.nullable() }));

const decisionTokenInfoSchema = conforms<DecisionTokenInfo>()(
  z.looseObject({
    id: idSchema,
    name: z.string().max(200),
    scopes: z.array(z.string().max(100)).transform((s) => s.filter((v): v is 'decisions:ask' => v === 'decisions:ask')),
    channelId: nullableId,
    channelName: z.string().max(500).nullable(),
    createdAt: isoDateSchema,
    lastUsedAt: nullableDate,
    expiresAt: isoDateSchema,
  }),
);

export interface ChatDecisionTokensResponse {
  tokens: DecisionTokenInfo[];
}
export const chatDecisionTokensResponseSchema = conforms<ChatDecisionTokensResponse>()(z.looseObject({ tokens: z.array(decisionTokenInfoSchema) }));

export interface ChatDecisionTokenCreated {
  token: string;
  info: DecisionTokenInfo;
}
export const chatDecisionTokenCreatedSchema = conforms<ChatDecisionTokenCreated>()(z.looseObject({ token: z.string().min(1).max(500), info: decisionTokenInfoSchema }));

export interface ChatSearchHit {
  message: ChatMessageView;
  channel: { id: Id; name: string; kind: ChannelKind };
  snippet: string;
  rank: number;
  matchedAttachmentIds?: Id[];
}
const channelRefSchema = z.looseObject({ id: idSchema, name: z.string().max(500), kind: channelKind });

export interface ChatSearchResponse {
  results: ChatSearchHit[];
}
export const chatSearchResponseSchema = conforms<ChatSearchResponse>()(
  z.looseObject({
    results: z.array(z.looseObject({ message: chatMessageSchema, channel: channelRefSchema, snippet: z.string(), rank: z.number(), matchedAttachmentIds: z.array(idSchema).optional() })),
  }),
);

export interface ChatTaskOptions {
  agents: { id: Id; name: string; slug: string }[];
  workflows: { id: Id; name: string }[];
}
export const chatTaskOptionsSchema = conforms<ChatTaskOptions>()(
  z.looseObject({
    agents: z.array(z.looseObject({ id: idSchema, name: z.string().max(500), slug: z.string().max(200) })),
    workflows: z.array(z.looseObject({ id: idSchema, name: z.string().max(500) })),
  }),
);

export interface ChatTaskBoardsResponse {
  boards: { id: Id; name: string; isDefault: boolean }[];
}
export const chatTaskBoardsResponseSchema = conforms<ChatTaskBoardsResponse>()(z.looseObject({ boards: z.array(z.looseObject({ id: idSchema, name: z.string().max(500), isDefault: z.boolean() })) }));

export interface ChatAttachmentConfig {
  maxBytes: number;
  perMessage: number;
}
export const chatAttachmentConfigSchema = conforms<ChatAttachmentConfig>()(z.looseObject({ maxBytes: count, perMessage: count }));

export type ChatAttachmentKind = 'image' | 'media' | 'document' | 'other';

export interface ChatAttachmentListItem {
  attachment: Attachment;
  kind: ChatAttachmentKind;
  messageId: Id;
  threadId: Id | null;
  channel: { id: Id; name: string; kind: ChannelKind };
  author: Actor;
  postedAt: IsoDate;
}

export interface ChatAttachmentListPage {
  attachments: ChatAttachmentListItem[];
  hasMore: boolean;
}
export const chatAttachmentListPageSchema = conforms<ChatAttachmentListPage>()(
  z.looseObject({
    attachments: z.array(
      z.looseObject({
        attachment: attachmentSchema,
        kind: tolerantEnum(['image', 'media', 'document', 'other'], 'other'),
        messageId: idSchema,
        threadId: nullableId,
        channel: channelRefSchema,
        author: listActorSchema,
        postedAt: isoDateSchema,
      }),
    ),
    hasMore: z.boolean(),
  }),
);

export interface ChatAttachmentLink {
  url: string;
  expiresAt: IsoDate;
}
export const chatAttachmentLinkSchema = conforms<ChatAttachmentLink>()(z.looseObject({ url: z.string().min(1).max(8000), expiresAt: isoDateSchema }));

export interface ChatTaskResponse {
  task: Task;
}
export const chatTaskResponseSchema = conforms<ChatTaskResponse>()(z.looseObject({ task: unvalidatedObject<Task>() }));

export interface ChatKnowledgeDocResponse {
  doc: KnowledgeDoc;
}
export const chatKnowledgeDocResponseSchema = conforms<ChatKnowledgeDocResponse>()(z.looseObject({ doc: unvalidatedObject<KnowledgeDoc>() }));

const conversationImportSchema = conforms<ChatConversationImport>()(
  z.looseObject({
    source: tolerantEnum(['claude_code'], 'claude_code'),
    deviceId: idSchema,
    sessionId: z.string().max(500),
    title: z.string().max(2000).nullable(),
    projectPath: z.string().max(4000).nullable(),
    gitBranch: z.string().max(500).nullable(),
    importedBy: idSchema,
    importedAt: isoDateSchema,
    messageCount: count,
    imported: count,
    truncated: z.boolean(),
    continuedAt: nullableDate,
  }),
);

const conversationSummarySchema = conforms<ChatConversationSummary>()(
  z.looseObject({
    id: idSchema,
    channelId: idSchema,
    title: z.string().max(2000),
    titleSource: tolerantEnum(['auto', 'manual'], 'auto'),
    createdBy: idSchema,
    createdAt: isoDateSchema,
    lastMessageAt: nullableDate,
    archivedAt: nullableDate,
    import: droppable(conversationImportSchema.nullable()),
    hidden: z.boolean(),
    lastReadAt: nullableDate,
    unread: count,
    mentions: count,
  }),
);

export interface ChatConversationList {
  main: { unread: number; mentions: number; lastMessageAt: IsoDate | null; lastReadAt: IsoDate | null };
  conversations: ChatConversationSummary[];
}
export const chatConversationListSchema = conforms<ChatConversationList>()(
  z.looseObject({
    main: z.looseObject({ unread: count, mentions: count, lastMessageAt: nullableDate, lastReadAt: nullableDate }),
    conversations: z.array(conversationSummarySchema),
  }),
);

export interface ChatConversationResponse {
  conversation: ChatConversationSummary;
}
export const chatConversationResponseSchema = conforms<ChatConversationResponse>()(z.looseObject({ conversation: conversationSummarySchema }));

const threadSubscriptionSchema = conforms<ThreadSubscription>()(z.looseObject({ channelId: idSchema, threadId: idSchema, userId: idSchema, state: threadSubscriptionState, updatedAt: isoDateSchema }));

export interface ChatThreadSubscriptionResponse {
  subscription: ThreadSubscription;
}
export const chatThreadSubscriptionResponseSchema = conforms<ChatThreadSubscriptionResponse>()(z.looseObject({ subscription: threadSubscriptionSchema }));

const reminderTargetSchema = z
  .looseObject({ kind: z.string().max(40), channelId: idSchema.optional(), messageId: idSchema.optional(), threadId: nullableId.optional() })
  .transform((t): ReminderTarget =>
    t.kind === 'message' && t.channelId && t.messageId ? { kind: 'message', channelId: t.channelId, messageId: t.messageId, threadId: t.threadId ?? null } : { kind: 'note' },
  );

const reminderSchema = conforms<Reminder>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    userId: idSchema,
    target: reminderTargetSchema,
    note: z.string(),
    remindAt: isoDateSchema,
    status: tolerantEnum(['pending', 'fired', 'done', 'cancelled'], 'pending'),
    snoozeCount: count,
    firedAt: nullableDate,
    completedAt: nullableDate,
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    preview: droppable(z.looseObject({ channelName: z.string().max(500), authorName: z.string().max(500), excerpt: z.string(), link: z.string().max(4000) }).nullable()),
  }),
);

export interface ChatReminderSummary {
  due: number;
  next: IsoDate | null;
}
export const chatReminderSummarySchema = conforms<ChatReminderSummary>()(z.looseObject({ due: count, next: nullableDate }));

export interface ChatReminderList {
  reminders: Reminder[];
  summary: ChatReminderSummary;
}
export const chatReminderListSchema = conforms<ChatReminderList>()(z.looseObject({ reminders: z.array(reminderSchema), summary: chatReminderSummarySchema }));

export interface ChatReminderResponse {
  reminder: Reminder;
}
export const chatReminderResponseSchema = conforms<ChatReminderResponse>()(z.looseObject({ reminder: reminderSchema }));

const feedbackRating = z.enum(['up', 'down']);

export interface ChatAgentRatingsResponse {
  ratings: Record<Id, AgentFeedbackRating>;
}
export const chatAgentRatingsResponseSchema = conforms<ChatAgentRatingsResponse>()(
  z.looseObject({
    ratings: z.record(z.string().max(200), z.unknown()).transform((r) => {
      const out: Record<Id, AgentFeedbackRating> = {};
      for (const [k, v] of Object.entries(r)) {
        const p = feedbackRating.safeParse(v);
        if (p.success) out[k] = p.data;
      }
      return out;
    }),
  }),
);

export interface ChatAgentFeedbackResponse {
  feedback: AgentFeedbackResult;
}
export const chatAgentFeedbackResponseSchema = conforms<ChatAgentFeedbackResponse>()(
  z.looseObject({
    feedback: z.looseObject({ rating: feedbackRating, lesson: tolerantEnum(['shared', 'suggested'], null).nullable(), memoryId: nullableId }),
  }),
);
