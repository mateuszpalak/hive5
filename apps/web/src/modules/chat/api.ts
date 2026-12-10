import {
  chatAttachmentConfigSchema,
  chatAttachmentLinkSchema,
  chatAttachmentListPageSchema,
  chatCancelResponseSchema,
  chatChannelDetailsSchema,
  chatChannelMembersResponseSchema,
  chatChannelResponseSchema,
  chatChannelsResponseSchema,
  chatChoiceAnswerResponseSchema,
  chatConversationListSchema,
  chatConversationResponseSchema,
  chatDecisionTokenCreatedSchema,
  chatDecisionTokensResponseSchema,
  chatDirectoryResponseSchema,
  chatKnowledgeDocResponseSchema,
  chatMessageResponseSchema,
  chatMessagesPageSchema,
  chatReactionsResponseSchema,
  chatReadStateSchema,
  chatReminderListSchema,
  chatReminderResponseSchema,
  chatReminderSummarySchema,
  chatRemoteAgentsResponseSchema,
  chatSearchResponseSchema,
  chatTaskBoardsResponseSchema,
  chatTaskOptionsSchema,
  chatTaskResponseSchema,
  chatThreadSchema,
  chatThreadSubscriptionResponseSchema,
  chatTranscriptResponseSchema,
} from '@hive/contracts';
import type {
  Actor,
  AnswerChoiceBody,
  ChannelNotificationLevel,
  CreateDecisionTokenBody,
  Id,
  Mention,
  ReminderPreset,
  ReminderTarget,
  RemoteAgentMentionable,
  TaskPriority,
  ThreadSubscriptionState,
} from '@hive/contracts';
import { api } from '@/shell';
import type { ReminderListStatus } from './types';

const B = '/api/chat';

export const chatKeys = {
  all: ['chat'] as const,
  directory: (orgId: Id) => ['chat', 'directory', orgId] as const,
  remoteAgents: (orgId: Id) => ['chat', 'remote-agents', orgId] as const,
  channels: (orgId: Id) => ['chat', 'channels', orgId] as const,
  browse: (orgId: Id, q: string, archived = false) => ['chat', 'browse', orgId, q, archived ? 'archived' : 'active'] as const,
  channel: (channelId: Id) => ['chat', 'channel', channelId] as const,
  members: (channelId: Id) => ['chat', 'members', channelId] as const,
  messages: (channelId: Id, conversationId: Id | null = null) => ['chat', 'messages', channelId, conversationId ?? 'main'] as const,
  messagesAll: (channelId: Id) => ['chat', 'messages', channelId] as const,
  conversations: (channelId: Id) => ['chat', 'conversations', channelId] as const,
  thread: (rootId: Id) => ['chat', 'thread', rootId] as const,
  transcript: (messageId: Id, thread: boolean) => ['chat', 'transcript', messageId, thread] as const,
  search: (orgId: Id, q: unknown) => ['chat', 'search', orgId, q] as const,
  taskOptions: (orgId: Id) => ['chat', 'task-options', orgId] as const,
  taskBoards: (orgId: Id, projectId: Id) => ['chat', 'task-boards', orgId, 'project', projectId] as const,
  attachmentConfig: () => ['chat', 'attachments', 'config'] as const,
  sharedFiles: (orgId: Id, q: string) => ['chat', 'attachments', 'shared', orgId, q] as const,
  reminders: (orgId: Id, status: ReminderListStatus) => ['chat', 'reminders', orgId, status] as const,
  remindersAll: (orgId: Id) => ['chat', 'reminders', orgId] as const,
  reminderSummary: (orgId: Id) => ['chat', 'reminders', orgId, 'summary'] as const,
};

export type ReminderWhen = { preset: Exclude<ReminderPreset, 'custom'>; timeZone: string } | { remindAt: string };

export const chatApi = {
  directory: () => api.get(`${B}/directory`, chatDirectoryResponseSchema),
  remoteAgents: () =>
    api
      .get('/api/a2a/mentionables', chatRemoteAgentsResponseSchema)
      .then((r) => r.remoteAgents)
      .catch(() => [] as RemoteAgentMentionable[]),
  channels: () => api.get(`${B}/channels`, chatChannelsResponseSchema).then((r) => r.channels),
  browse: (q: string, archived = false) => api.get(`${B}/channels/browse`, chatChannelsResponseSchema, { query: { q, ...(archived ? { archived: '1' } : {}) } }).then((r) => r.channels),
  channel: (id: Id) => api.get(`${B}/channels/${id}`, chatChannelDetailsSchema),
  createChannel: (body: { name: string; kind: 'public' | 'private'; topic?: string; projectId?: Id | null; members?: Mention[]; ttlDays?: number | null }) =>
    api.post(`${B}/channels`, body, chatChannelResponseSchema).then((r) => r.channel),
  updateChannel: (id: Id, patch: { name?: string; topic?: string; archived?: boolean; projectId?: Id | null; ttlDays?: number | null }) =>
    api.patch(`${B}/channels/${id}`, patch, chatChannelResponseSchema).then((r) => r.channel),
  join: (id: Id) => api.post(`${B}/channels/${id}/join`, {}, chatChannelResponseSchema).then((r) => r.channel),
  leave: (id: Id) => api.post(`${B}/channels/${id}/leave`),
  members: (id: Id) => api.get(`${B}/channels/${id}/members`, chatChannelMembersResponseSchema).then((r) => r.members),
  addMembers: (id: Id, members: Mention[]) => api.post(`${B}/channels/${id}/members`, { members }, chatChannelMembersResponseSchema).then((r) => r.members),
  removeMember: (id: Id, m: Mention) => api.delete(`${B}/channels/${id}/members/${m.kind}/${m.id}`),
  markRead: (id: Id, at?: string, conversationId?: Id | null) => api.post(`${B}/channels/${id}/read`, { ...(at ? { at } : {}), ...(conversationId ? { conversationId } : {}) }, chatReadStateSchema),
  openDm: (members: Mention[]) => api.post(`${B}/dms`, { members }, chatChannelResponseSchema).then((r) => r.channel),
  messages: (id: Id, before?: string, conversationId?: Id | null) =>
    api.get(`${B}/channels/${id}/messages`, chatMessagesPageSchema, { query: { before, limit: 50, ...(conversationId ? { conversation: conversationId } : {}) } }),
  post: (
    channelId: Id,
    body: {
      body: string;
      threadId?: Id | null;
      clientId?: string;
      attachmentIds?: Id[];
      alsoSendToChannel?: boolean;
      conversationId?: Id | null;
      planFirst?: boolean;
      runnerTarget?: string;
      repoId?: Id;
    },
  ) => api.post(`${B}/channels/${channelId}/messages`, body, chatMessageResponseSchema).then((r) => r.message),
  message: (id: Id) => api.get(`${B}/messages/${id}`, chatMessageResponseSchema).then((r) => r.message),
  thread: (rootId: Id) => api.get(`${B}/messages/${rootId}/thread`, chatThreadSchema),
  transcript: (id: Id, thread: boolean) => api.get(`${B}/messages/${id}/transcript`, chatTranscriptResponseSchema, { query: { thread: thread ? '1' : '0' } }).then((r) => r.transcript),
  edit: (id: Id, body: string) => api.patch(`${B}/messages/${id}`, { body }, chatMessageResponseSchema).then((r) => r.message),
  remove: (id: Id) => api.delete(`${B}/messages/${id}`),
  react: (id: Id, emoji: string) => api.post(`${B}/messages/${id}/reactions`, { emoji }, chatReactionsResponseSchema).then((r) => r.reactions),
  cancelAgent: (id: Id) => api.post(`${B}/messages/${id}/cancel`, {}, chatCancelResponseSchema),
  answerChoice: (id: Id, body: AnswerChoiceBody) => api.post(`${B}/messages/${id}/choice`, body, chatChoiceAnswerResponseSchema),
  decisionTokens: () => api.get(`${B}/decision-tokens`, chatDecisionTokensResponseSchema).then((r) => r.tokens),
  createDecisionToken: (body: CreateDecisionTokenBody) => api.post(`${B}/decision-tokens`, body, chatDecisionTokenCreatedSchema),
  revokeDecisionToken: (id: Id) => api.delete(`${B}/decision-tokens/${id}`),
  search: (query: { q: string; from?: string; in?: string; has?: string; is?: string; after?: string; before?: string }, limit?: number) =>
    api.get(`${B}/search`, chatSearchResponseSchema, { query: { ...query, limit } }).then((r) => r.results),
  taskOptions: () => api.get(`${B}/task-options`, chatTaskOptionsSchema),
  taskBoards: (q: { projectId?: Id }) => api.get(`${B}/task-boards`, chatTaskBoardsResponseSchema, { query: q }),
  attachmentConfig: () => api.get(`${B}/attachments/config`, chatAttachmentConfigSchema),
  discardAttachment: (id: Id) => api.delete(`${B}/attachments/${id}`),
  sharedFiles: (q: string, limit = 30) => api.get(`${B}/attachments`, chatAttachmentListPageSchema, { query: { q: q || undefined, limit } }),
  attachmentLink: (id: Id, opts: { download?: boolean; thumb?: boolean }) => api.post(`${B}/attachments/${id}/link`, opts, chatAttachmentLinkSchema),
  createTask: (
    messageId: Id,
    body: { projectId: Id; boardId?: Id; title?: string; description?: string; includeThread: boolean; priority?: TaskPriority; assignee?: Actor | null; startWorkflowId?: Id },
  ) => api.post(`${B}/messages/${messageId}/task`, body, chatTaskResponseSchema).then((r) => r.task),
  saveKnowledge: (messageId: Id, body: { scope: 'org' | 'project' | 'user'; projectId?: Id; title?: string; note?: string; tags?: string[]; includeThread: boolean }) =>
    api.post(`${B}/messages/${messageId}/knowledge`, body, chatKnowledgeDocResponseSchema).then((r) => r.doc),

  conversations: (channelId: Id) => api.get(`${B}/channels/${channelId}/conversations`, chatConversationListSchema),
  createConversation: (channelId: Id, title?: string) => api.post(`${B}/channels/${channelId}/conversations`, title ? { title } : {}, chatConversationResponseSchema).then((r) => r.conversation),
  updateConversation: (id: Id, patch: { title?: string; archived?: boolean; hidden?: boolean }) =>
    api.patch(`${B}/conversations/${id}`, patch, chatConversationResponseSchema).then((r) => r.conversation),
  deleteConversation: (id: Id) => api.delete(`${B}/conversations/${id}`),
  continueImport: (id: Id) => api.post(`${B}/conversations/${id}/continue`, {}, chatConversationResponseSchema).then((r) => r.conversation),

  extendChannel: (id: Id, ttlDays?: number) => api.post(`${B}/channels/${id}/extend`, ttlDays ? { ttlDays } : {}, chatChannelResponseSchema).then((r) => r.channel),
  setNotificationLevel: (id: Id, level: ChannelNotificationLevel | null) => api.put(`${B}/channels/${id}/notifications`, { level }, chatChannelResponseSchema).then((r) => r.channel),
  setThreadSubscription: (messageId: Id, state: ThreadSubscriptionState) =>
    api.put(`${B}/messages/${messageId}/subscription`, { state }, chatThreadSubscriptionResponseSchema).then((r) => r.subscription),
  reminders: (status: ReminderListStatus) => api.get(`${B}/reminders`, chatReminderListSchema, { query: { status } }),
  reminderSummary: () => api.get(`${B}/reminders/summary`, chatReminderSummarySchema),
  createReminder: (body: { target: ReminderTarget; note?: string } & ReminderWhen) => api.post(`${B}/reminders`, body, chatReminderResponseSchema).then((r) => r.reminder),
  snoozeReminder: (id: Id, when: ReminderWhen) => api.post(`${B}/reminders/${id}/snooze`, when, chatReminderResponseSchema).then((r) => r.reminder),
  completeReminder: (id: Id) => api.post(`${B}/reminders/${id}/complete`, {}, chatReminderResponseSchema).then((r) => r.reminder),
  updateReminder: (id: Id, patch: { note?: string; remindAt?: string; status?: 'pending' | 'done' }) => api.patch(`${B}/reminders/${id}`, patch, chatReminderResponseSchema).then((r) => r.reminder),
  deleteReminder: (id: Id) => api.delete(`${B}/reminders/${id}`),
  activity: (clientId: string) => api.post(`${B}/activity`, { clientId }),
};
