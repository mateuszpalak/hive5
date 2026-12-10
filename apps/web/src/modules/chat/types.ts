import type { ChatChannelMemberRole, ChatChannelView } from '@hive/contracts';
import type { Actor, AgentStatusLine, Attachment, Channel, ChatConversationSummary, Id, IsoDate, Mention, Message, Reaction, Reminder, ThreadSubscriptionState, Transcript } from '@hive/contracts';

export type ChannelMemberRole = ChatChannelMemberRole;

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
  skills?: string[];
  statusLine?: AgentStatusLine | null;
}

export interface Directory {
  users: DirectoryUser[];
  agents: DirectoryAgent[];
}

export type ChatMessage = Message & { lastReplyAt?: IsoDate | null; pending?: boolean; failed?: boolean };

export interface ConversationList {
  main: { unread: number; mentions: number; lastMessageAt: IsoDate | null; lastReadAt: IsoDate | null };
  conversations: ChatConversationSummary[];
}

export interface MessagesPage {
  messages: ChatMessage[];
  hasMore: boolean;
}

export interface ThreadData {
  root: ChatMessage;
  replies: ChatMessage[];
  subscription?: { state: ThreadSubscriptionState; explicit: boolean };
}

export type ReminderListStatus = 'active' | 'due' | 'pending' | 'done' | 'all';

export interface ReminderSummary {
  due: number;
  next: IsoDate | null;
}

export interface ReminderList {
  reminders: Reminder[];
  summary: ReminderSummary;
}

export interface SharedFile {
  attachment: Attachment;
  kind: 'image' | 'media' | 'document' | 'other';
  messageId: Id;
  threadId: Id | null;
  channel: { id: Id; name: string; kind: ChannelSummary['kind'] };
  author: Actor;
  postedAt: string;
}

export interface SharedFilesPage {
  attachments: SharedFile[];
  hasMore: boolean;
}

export interface SearchHit {
  message: ChatMessage;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  snippet: string;
  rank: number;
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

export interface TaskBoardsResponse {
  boards: { id: Id; name: string; isDefault: boolean }[];
}

export type { Mention, Reaction, Transcript };
