import type { Actor } from '../identity.ts';
import type { Id, JsonObject } from '../primitives.ts';
import type { Message, Transcript, Channel, Mention } from '../chat.ts';
import type { SearchMode } from '../knowledge.ts';
import type { ClaudeCliTranscript } from '../claude-cli-sessions.ts';
import type { StoredAttachment } from '../attachments.ts';
import type { MessageSearchHit } from '../search.ts';
import type { OpenQuestion } from '../statuses.ts';
import type { ChatRemindersService } from '../reminders.ts';
import type { ChatDecisionsService } from '../decisions.ts';
import type { ChannelSummary } from '../modules.ts';

export interface PostMessageInput {
  channelId: Id;
  author: Actor;
  body: string;
  threadId?: Id | null;
  metadata?: JsonObject;
  orgId?: Id;
  onBehalfOf?: Id;
  attachmentIds?: Id[];
  conversationId?: Id | null;
}

export interface ChatService {
  postMessage(input: PostMessageInput): Promise<Message>;
  getThreadTranscript(input: { messageId: Id; includeThread?: boolean }): Promise<Transcript>;
  getChannelUserIds(channelId: Id): Promise<Id[]>;
  ensureDirectChannel(input: { orgId: Id; members: { kind: 'user' | 'agent'; id: Id }[]; createdBy?: Id }): Promise<{ channelId: Id }>;
  getChannel(channelId: Id): Promise<Channel | null>;
  getMessage(messageId: Id): Promise<Message | null>;
  addMembers(channelId: Id, members: Mention[], actor: Actor): Promise<void>;
  canRead(userId: Id, channelId: Id): Promise<boolean>;
  canWrite(userId: Id, channelId: Id): Promise<boolean>;
  canManage?(userId: Id, channelId: Id): Promise<boolean>;
  listChannels(orgId: Id): Promise<ChannelSummary[]>;
  getAttachment(attachmentId: Id): Promise<StoredAttachment | null>;
  readAttachment(attachmentId: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null>;
  searchMessages?(input: { orgId: Id; userId: Id; query: string; mode?: SearchMode; channelId?: Id; limit?: number }): Promise<MessageSearchHit[]>;
  reminders?: ChatRemindersService;
  decisions?: ChatDecisionsService;
  agentQuestionsFor?(input: {
    orgId: Id;
    personId: Id;
    viewerId: Id;
    since: Date;
    answeredSince: Date;
    limit: number;
  }): Promise<(Omit<OpenQuestion, 'agentName' | 'kind'> & { kind: 'choice' | 'message' })[]>;
  createChannel?(input: {
    orgId: Id;
    userId: Id;
    name: string;
    kind: 'public' | 'private';
    topic?: string;
    projectId?: Id | null;
    members?: Mention[];
    ttlDays?: number | null;
    templateSlug?: string | null;
  }): Promise<Channel>;
  importClaudeConversation(input: { orgId: Id; userId: Id; agentId: Id; deviceId: Id; transcript: ClaudeCliTranscript }): Promise<{ channelId: Id; conversationId: Id; imported: number }>;
}
