import type {
  Actor,
  AgentStatusLine,
  Attachment,
  Channel,
  ChannelNotificationLevel,
  ChatConversationSummary,
  Id,
  IsoDate,
  Mention,
  Message,
  Reaction,
  Reminder,
  ThreadSubscriptionState,
  Transcript,
} from '@hive/contracts';

/** Mirrors apps/server/src/modules/chat/types.ts (wire format of /api/chat). */
export type ChannelMemberRole = 'owner' | 'member';

export interface ChannelSummary extends Channel {
  isDefault: boolean;
  isMember: boolean;
  myRole: ChannelMemberRole | null;
  lastReadAt: IsoDate | null;
  unread: number;
  mentions: number;
  lastMessageAt: IsoDate | null;
  memberCount: number;
  /** v2: where agents run for me in this conversation (null = each agent's default runner) */
  agentRunner?: string | null;
  members?: Mention[];
  /** v3: my effective notification level / whether I chose it */
  notificationLevel?: ChannelNotificationLevel;
  notificationLevelExplicit?: boolean;
}

export interface ChannelMemberInfo {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatarUrl: string | null;
  role: ChannelMemberRole;
  joinedAt: IsoDate;
}

export interface DirectoryUser {
  id: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  /** F11 (older servers: absent) */
  statusEmoji?: string | null;
  statusText?: string;
  statusExpiresAt?: IsoDate | null;
}

export interface DirectoryAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
  /** skill slugs (older servers: absent) */
  skills?: string[];
  /** F11: the agent's `set_status` line (older servers: absent) */
  statusLine?: AgentStatusLine | null;
}

export interface Directory {
  users: DirectoryUser[];
  agents: DirectoryAgent[];
}

export type ChatMessage = Message & { lastReplyAt?: IsoDate | null; pending?: boolean; failed?: boolean };

/** PLQ-407: GET /channels/:id/conversations */
export interface ConversationList {
  /** the main tab („Główna”): messages without a conversation */
  main: { unread: number; mentions: number; lastMessageAt: IsoDate | null; lastReadAt: IsoDate | null };
  /** every tab, also closed (hidden) and archived ones, oldest first */
  conversations: ChatConversationSummary[];
}

export interface MessagesPage {
  messages: ChatMessage[];
  hasMore: boolean;
}

export interface ThreadData {
  root: ChatMessage;
  replies: ChatMessage[];
  /** v3: my follow / mute state of the thread */
  subscription?: { state: ThreadSubscriptionState; explicit: boolean };
}

/** v3 (PLAN §15.1 p.2): GET /reminders?status= */
export type ReminderListStatus = 'active' | 'due' | 'pending' | 'done' | 'all';

export interface ReminderSummary {
  /** fired, not handled yet */
  due: number;
  /** next pending time */
  next: IsoDate | null;
}

export interface ReminderList {
  reminders: Reminder[];
  summary: ReminderSummary;
}

export interface SearchHit {
  message: ChatMessage;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  snippet: string;
  rank: number;
  /** attachments whose name/content matched (server ≥ v2) */
  matchedAttachmentIds?: Id[];
}

export type AttachmentKind = 'image' | 'media' | 'document' | 'other';

export interface AttachmentListItem {
  attachment: Attachment;
  kind: AttachmentKind;
  messageId: Id;
  threadId: Id | null;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  author: Actor;
  postedAt: IsoDate;
}

export interface AttachmentListPage {
  attachments: AttachmentListItem[];
  hasMore: boolean;
}

export interface ChannelDetails {
  channel: ChannelSummary;
  canManage: boolean;
  canWrite: boolean;
}

export interface TaskOptions {
  agents: { id: Id; name: string; slug: string }[];
  workflows: { id: Id; name: string }[];
}

export type { Mention, Reaction, Transcript };
