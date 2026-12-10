import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { Actor } from './identity.ts';

export type ChannelKind = 'public' | 'private' | 'dm' | 'group_dm';

export interface Channel {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  kind: ChannelKind;
  name: string;
  topic: string;
  createdBy: Id;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
  ephemeral?: boolean;
  ttlDays?: number | null;
  expiresAt?: IsoDate | null;
  lastActivityAt?: IsoDate | null;
  archiveReason?: ChannelArchiveReason | null;
  templateSlug?: string | null;
}

export type ChannelArchiveReason = 'manual' | 'ttl';

export type MemberKind = 'user' | 'agent';

export interface ChannelMember {
  channelId: Id;
  memberKind: MemberKind;
  memberId: Id;
  lastReadAt: IsoDate | null;
  joinedAt: IsoDate;
  notificationLevel?: ChannelNotificationLevel;
}

export type ChannelNotificationLevel = 'all' | 'mentions' | 'none';
export const CHANNEL_NOTIFICATION_LEVELS = ['all', 'mentions', 'none'] as const satisfies readonly ChannelNotificationLevel[];

export interface Mention {
  kind: MemberKind;
  id: Id;
  auto?: boolean;
}

export interface Reaction {
  emoji: string;
  userIds: Id[];
}

export interface Attachment {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  sha256?: string | null;
  width?: number | null;
  height?: number | null;
  thumbnailUrl?: string | null;
}

export interface Message {
  id: Id;
  channelId: Id;
  threadId: Id | null;
  author: Actor;
  body: string;
  mentions: Mention[];
  reactions: Reaction[];
  attachments: Attachment[];
  replyCount: number;
  metadata: JsonObject;
  editedAt: IsoDate | null;
  deletedAt: IsoDate | null;
  createdAt: IsoDate;
  alsoSentToChannel?: boolean;
  conversationId?: Id | null;
}

export interface ChatConversation {
  id: Id;
  channelId: Id;
  title: string;
  titleSource: 'auto' | 'manual';
  createdBy: Id;
  createdAt: IsoDate;
  lastMessageAt: IsoDate | null;
  archivedAt: IsoDate | null;
  import?: ChatConversationImport | null;
}

export interface ChatConversationImport {
  source: 'claude_code';
  deviceId: Id;
  sessionId: string;
  title: string | null;
  projectPath: string | null;
  gitBranch: string | null;
  importedBy: Id;
  importedAt: IsoDate;
  messageCount: number;
  imported: number;
  truncated: boolean;
  continuedAt: IsoDate | null;
}

export interface ChatConversationSummary extends ChatConversation {
  hidden: boolean;
  lastReadAt: IsoDate | null;
  unread: number;
  mentions: number;
}

export interface Transcript {
  channelId: Id;
  threadId: Id | null;
  messages: Message[];
  markdown: string;
}
