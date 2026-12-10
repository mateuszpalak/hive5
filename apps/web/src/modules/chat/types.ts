import type {
  ChatAttachmentKind,
  ChatAttachmentListItem,
  ChatAttachmentListPage,
  ChatChannelDetails,
  ChatChannelMemberInfo,
  ChatChannelMemberRole,
  ChatChannelView,
  ChatConversationList,
  ChatDirectory,
  ChatDirectoryAgent,
  ChatDirectoryUser,
  ChatReminderList,
  ChatReminderSummary,
  ChatTaskBoardsResponse,
  ChatTaskOptions,
} from '@hive/contracts';
import type { Channel, Id, IsoDate, Mention, Message, Reaction, ThreadSubscriptionState, Transcript } from '@hive/contracts';

export type ChannelMemberRole = ChatChannelMemberRole;

export type ChannelSummary = ChatChannelView;

export type ChannelMemberInfo = ChatChannelMemberInfo;

export type DirectoryUser = ChatDirectoryUser;

export type DirectoryAgent = ChatDirectoryAgent;

export type Directory = ChatDirectory;

export type ChatMessage = Message & { lastReplyAt?: IsoDate | null; pending?: boolean; failed?: boolean };

export type ConversationList = ChatConversationList;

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

export type ReminderSummary = ChatReminderSummary;

export type ReminderList = ChatReminderList;

export type SharedFile = ChatAttachmentListItem;

export type SharedFilesPage = ChatAttachmentListPage;

export interface SearchHit {
  message: ChatMessage;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  snippet: string;
  rank: number;
  matchedAttachmentIds?: Id[];
}

export type AttachmentKind = ChatAttachmentKind;

export type AttachmentListItem = ChatAttachmentListItem;

export type AttachmentListPage = ChatAttachmentListPage;

export type ChannelDetails = ChatChannelDetails;

export type TaskOptions = ChatTaskOptions;

export type TaskBoardsResponse = ChatTaskBoardsResponse;

export type { Mention, Reaction, Transcript };
