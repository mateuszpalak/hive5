import type { ChatChannelMemberRole, ChatChannelView } from '@hive/contracts';
import type { Actor, AgentStatusLine, Attachment, Channel, Id, IsoDate, Message, ThreadSubscriptionState } from '@hive/contracts';

export type ChannelMemberRole = ChatChannelMemberRole;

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

export type ChannelSummary = ChatChannelView;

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
  skills: string[];
  statusLine?: AgentStatusLine | null;
  createdAt?: IsoDate | null;
}

export interface SearchHit {
  message: Message;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  snippet: string;
  rank: number;
  matchedAttachmentIds: Id[];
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

export interface ChatNotificationHints {
  activeElsewhere: boolean;
  activeClientIds: string[];
}

export interface ThreadSubscriptionInfo {
  state: ThreadSubscriptionState;
  explicit: boolean;
}

export type { ChatRemindersService } from '@hive/contracts';
