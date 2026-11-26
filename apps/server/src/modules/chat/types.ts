import type { Actor, Attachment, Channel, Id, IsoDate, Mention, Message } from '@hive/contracts';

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
}

export interface DirectoryAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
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
