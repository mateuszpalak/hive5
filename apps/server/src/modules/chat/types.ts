import type {
  Actor,
  AgentStatusLine,
  Attachment,
  Channel,
  ChannelNotificationLevel,
  Id,
  IsoDate,
  Mention,
  Message,
  Reminder,
  ReminderStatus,
  ReminderTarget,
  ThreadSubscriptionState,
} from '@hive/contracts';

export type ChannelMemberRole = 'owner' | 'member';

export interface ChannelRow extends Channel {
  dmKey: string | null;
  isDefault: boolean;
  updatedAt: IsoDate;
}

export interface MemberRow {
  channelId: Id;
  memberKind: 'user' | 'agent';
  memberId: Id;
  role: ChannelMemberRole;
  lastReadAt: IsoDate | null;
  joinedAt: IsoDate;
}

/** Channel as returned to clients (sidebar, browse, header). */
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
  /** all members — only for dm / group_dm (used to render the conversation name) */
  members?: Mention[];
  /** v3 (PLAN §15.1 p.6): my effective notification level (explicit or the default for the kind) */
  notificationLevel?: ChannelNotificationLevel;
  /** v3: true when the level was chosen by me (false = default for the kind) */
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
  /** F11: the person's status (expired ones are already left out) */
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
  /** skill slugs of the agent (the composer's „/” menu offers them) */
  skills: string[];
  /** F11: the agent's `set_status` line */
  statusLine?: AgentStatusLine | null;
}

export interface SearchHit {
  message: Message;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  snippet: string;
  rank: number;
  /** attachments of the message whose name/content matched the query */
  matchedAttachmentIds: Id[];
}

/** Files browser filter (`GET /attachments?kind=`). */
export type AttachmentKind = 'image' | 'media' | 'document' | 'other';

/** A posted attachment with its message context (files browser). */
export interface AttachmentListItem {
  attachment: Attachment;
  kind: AttachmentKind;
  messageId: Id;
  threadId: Id | null;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  author: Actor;
  postedAt: IsoDate;
}

// ---------------------------------------------------------------------------------------------
// v3 (PLAN §15.1 p.2, p.6)
// ---------------------------------------------------------------------------------------------

/** Notification payload of the chat module: `HiveNotification` + delivery hints. */
export interface ChatNotificationHints {
  /**
   * the recipient was active in Hive5 (any client) within the last 2 minutes — native popups
   * should be held back on clients other than `activeClientIds` (PLAN §15.1 p.6)
   */
  activeElsewhere: boolean;
  /** opaque per-tab ids (sent by the clients to POST /api/chat/activity) active in that window */
  activeClientIds: string[];
}

export interface ThreadSubscriptionInfo {
  state: ThreadSubscriptionState;
  /** chosen by the person (false = set automatically or default) */
  explicit: boolean;
}

export type { ChatRemindersService } from '@hive/contracts';

