import { chatChannelsResponseSchema, chatMessagesPageSchema } from '@hive/contracts';
import type {
  Actor,
  AnswerChoiceBody,
  ChannelNotificationLevel,
  ChannelRouterSettings,
  ChatConversationSummary,
  CreateDecisionTokenBody,
  DecisionTokenInfo,
  Id,
  KnowledgeDoc,
  Mention,
  Reaction,
  Reminder,
  RouterDecision,
  ReminderPreset,
  ReminderTarget,
  RemoteAgentMentionable,
  Task,
  TaskPriority,
  ThreadSubscription,
  ThreadSubscriptionState,
  Transcript,
} from '@hive/contracts';
import { api } from '@/shell';
import type {
  ChannelDetails,
  ChannelMemberInfo,
  ChannelSummary,
  ChatMessage,
  ConversationList,
  Directory,
  ReminderList,
  ReminderListStatus,
  ReminderSummary,
  SearchHit,
  SharedFilesPage,
  TaskBoardsResponse,
  TaskOptions,
  ThreadData,
} from './types';

const B = '/api/chat';

/** Query keys (always prefixed with 'chat'). */
export const chatKeys = {
  all: ['chat'] as const,
  directory: (orgId: Id) => ['chat', 'directory', orgId] as const,
  remoteAgents: (orgId: Id) => ['chat', 'remote-agents', orgId] as const,
  channels: (orgId: Id) => ['chat', 'channels', orgId] as const,
  browse: (orgId: Id, q: string, archived = false) => ['chat', 'browse', orgId, q, archived ? 'archived' : 'active'] as const,
  channel: (channelId: Id) => ['chat', 'channel', channelId] as const,
  members: (channelId: Id) => ['chat', 'members', channelId] as const,
  /** idea F3: router decisions of a channel (managers only) */
  routerLog: (channelId: Id) => ['chat', 'router-log', channelId] as const,
  /** one tab of a conversation (PLQ-407; null = the main tab "Main", and every non-DM channel) */
  messages: (channelId: Id, conversationId: Id | null = null) => ['chat', 'messages', channelId, conversationId ?? 'main'] as const,
  /** every tab of a channel (prefix of `messages`) */
  messagesAll: (channelId: Id) => ['chat', 'messages', channelId] as const,
  /** PLQ-407: tabs of a DM / group DM */
  conversations: (channelId: Id) => ['chat', 'conversations', channelId] as const,
  thread: (rootId: Id) => ['chat', 'thread', rootId] as const,
  transcript: (messageId: Id, thread: boolean) => ['chat', 'transcript', messageId, thread] as const,
  search: (orgId: Id, q: unknown) => ['chat', 'search', orgId, q] as const,
  taskOptions: (orgId: Id) => ['chat', 'task-options', orgId] as const,
  /** PLQ-459: boards of a project / the channel's default board for "Create a task from the conversation" */
  taskBoards: (orgId: Id, projectId: Id) => ['chat', 'task-boards', orgId, 'project', projectId] as const,
  channelBoard: (orgId: Id, channelId: Id) => ['chat', 'task-boards', orgId, 'channel', channelId] as const,
  attachmentConfig: () => ['chat', 'attachments', 'config'] as const,
  /** "Attach → From Files": files shared in my conversations, searched by name and content */
  sharedFiles: (orgId: Id, q: string) => ['chat', 'attachments', 'shared', orgId, q] as const,
  /** v3: reminders (private to me) */
  reminders: (orgId: Id, status: ReminderListStatus) => ['chat', 'reminders', orgId, status] as const,
  remindersAll: (orgId: Id) => ['chat', 'reminders', orgId] as const,
  reminderSummary: (orgId: Id) => ['chat', 'reminders', orgId, 'summary'] as const,
};

/** when a reminder fires: a preset (resolved by the server in `timeZone`) or an explicit time */
export type ReminderWhen = { preset: Exclude<ReminderPreset, 'custom'>; timeZone: string } | { remindAt: string };

export const chatApi = {
  directory: () => api.get<Directory>(`${B}/directory`),
  /** remote A2A agents offered in @-mentions (a2a module; [] when it is missing) */
  remoteAgents: () =>
    api
      .get<{ remoteAgents: RemoteAgentMentionable[] }>('/api/a2a/mentionables')
      .then((r) => r.remoteAgents)
      .catch(() => [] as RemoteAgentMentionable[]),
  channels: () => api.get(`${B}/channels`, chatChannelsResponseSchema).then((r) => r.channels),
  browse: (q: string, archived = false) => api.get(`${B}/channels/browse`, chatChannelsResponseSchema, { query: { q, ...(archived ? { archived: '1' } : {}) } }).then((r) => r.channels),
  channel: (id: Id) => api.get<ChannelDetails>(`${B}/channels/${id}`),
  createChannel: (body: { name: string; kind: 'public' | 'private'; topic?: string; projectId?: Id | null; members?: Mention[]; ttlDays?: number | null }) =>
    api.post<{ channel: ChannelSummary }>(`${B}/channels`, body).then((r) => r.channel),
  /** where agents run for me in this conversation (PLAN §4a); null = each agent's default */
  setAgentRunner: (id: Id, runner: string | null) => api.put<{ channel: ChannelSummary }>(`${B}/channels/${id}/agent-runner`, { runner }).then((r) => r.channel),
  updateChannel: (id: Id, patch: { name?: string; topic?: string; archived?: boolean; projectId?: Id | null; ttlDays?: number | null; agentRouter?: Partial<ChannelRouterSettings> }) =>
    api.patch<{ channel: ChannelSummary }>(`${B}/channels/${id}`, patch).then((r) => r.channel),
  routerLog: (id: Id) => api.get<{ decisions: RouterDecision[] }>(`${B}/channels/${id}/router-log`).then((r) => r.decisions),
  join: (id: Id) => api.post<{ channel: ChannelSummary }>(`${B}/channels/${id}/join`).then((r) => r.channel),
  leave: (id: Id) => api.post<void>(`${B}/channels/${id}/leave`),
  members: (id: Id) => api.get<{ members: ChannelMemberInfo[] }>(`${B}/channels/${id}/members`).then((r) => r.members),
  addMembers: (id: Id, members: Mention[]) => api.post<{ members: ChannelMemberInfo[] }>(`${B}/channels/${id}/members`, { members }).then((r) => r.members),
  removeMember: (id: Id, m: Mention) => api.delete<void>(`${B}/channels/${id}/members/${m.kind}/${m.id}`),
  /** `conversationId`: a tab of a DM (absent / null = the main tab) */
  markRead: (id: Id, at?: string, conversationId?: Id | null) =>
    api.post<{ unread: number; mentions: number; lastReadAt: string | null }>(`${B}/channels/${id}/read`, { ...(at ? { at } : {}), ...(conversationId ? { conversationId } : {}) }),
  openDm: (members: Mention[]) => api.post<{ channel: ChannelSummary }>(`${B}/dms`, { members }).then((r) => r.channel),
  messages: (id: Id, before?: string, conversationId?: Id | null) =>
    api.get(`${B}/channels/${id}/messages`, chatMessagesPageSchema, { query: { before, limit: 50, ...(conversationId ? { conversation: conversationId } : {}) } }),
  post: (channelId: Id, body: { body: string; threadId?: Id | null; clientId?: string; attachmentIds?: Id[]; alsoSendToChannel?: boolean; conversationId?: Id | null }) =>
    api.post<{ message: ChatMessage }>(`${B}/channels/${channelId}/messages`, body).then((r) => r.message),
  message: (id: Id) => api.get<{ message: ChatMessage }>(`${B}/messages/${id}`).then((r) => r.message),
  thread: (rootId: Id) => api.get<ThreadData>(`${B}/messages/${rootId}/thread`),
  transcript: (id: Id, thread: boolean) => api.get<{ transcript: Transcript }>(`${B}/messages/${id}/transcript`, { query: { thread: thread ? '1' : '0' } }).then((r) => r.transcript),
  edit: (id: Id, body: string) => api.patch<{ message: ChatMessage }>(`${B}/messages/${id}`, { body }).then((r) => r.message),
  remove: (id: Id) => api.delete<void>(`${B}/messages/${id}`),
  react: (id: Id, emoji: string) => api.post<{ reactions: Reaction[] }>(`${B}/messages/${id}/reactions`, { emoji }).then((r) => r.reactions),
  cancelAgent: (id: Id) => api.post<{ cancelled: boolean }>(`${B}/messages/${id}/cancel`),
  /** choice card: the answer is posted as the person's reply (returns the closed card + the reply) */
  /** a decision request's card answers without a reply message (`reply: null`, PLQ-432) */
  answerChoice: (id: Id, body: AnswerChoiceBody) => api.post<{ message: ChatMessage; reply: ChatMessage | null }>(`${B}/messages/${id}/choice`, body),
  decisionTokens: () => api.get<{ tokens: DecisionTokenInfo[] }>(`${B}/decision-tokens`).then((r) => r.tokens),
  createDecisionToken: (body: CreateDecisionTokenBody) => api.post<{ token: string; info: DecisionTokenInfo }>(`${B}/decision-tokens`, body),
  revokeDecisionToken: (id: Id) => api.delete(`${B}/decision-tokens/${id}`),
  /** `query`: free text + operator filters (see @/lib/search-chips chatSearchQuery) */
  search: (query: { q: string; from?: string; in?: string; has?: string; is?: string; after?: string; before?: string }, limit?: number) =>
    api.get<{ results: SearchHit[] }>(`${B}/search`, { query: { ...query, limit } }).then((r) => r.results),
  taskOptions: () => api.get<TaskOptions>(`${B}/task-options`),
  taskBoards: (q: { projectId?: Id; channelId?: Id }) => api.get<TaskBoardsResponse>(`${B}/task-boards`, { query: q }),
  attachmentConfig: () => api.get<{ maxBytes: number; perMessage: number }>(`${B}/attachments/config`),
  discardAttachment: (id: Id) => api.delete<void>(`${B}/attachments/${id}`),
  sharedFiles: (q: string, limit = 30) => api.get<SharedFilesPage>(`${B}/attachments`, { query: { q: q || undefined, limit } }),
  attachmentLink: (id: Id, opts: { download?: boolean; thumb?: boolean }) => api.post<{ url: string; expiresAt: string }>(`${B}/attachments/${id}/link`, opts),
  createTask: (
    messageId: Id,
    body: { projectId: Id; boardId?: Id; title?: string; description?: string; includeThread: boolean; priority?: TaskPriority; assignee?: Actor | null; startWorkflowId?: Id },
  ) => api.post<{ task: Task }>(`${B}/messages/${messageId}/task`, body).then((r) => r.task),
  saveKnowledge: (messageId: Id, body: { scope: 'org' | 'project' | 'user'; projectId?: Id; title?: string; note?: string; tags?: string[]; includeThread: boolean }) =>
    api.post<{ doc: KnowledgeDoc }>(`${B}/messages/${messageId}/knowledge`, body).then((r) => r.doc),

  // ---- PLQ-407: tabs of private conversations --------------------------------------------------
  conversations: (channelId: Id) => api.get<ConversationList>(`${B}/channels/${channelId}/conversations`),
  createConversation: (channelId: Id, title?: string) =>
    api.post<{ conversation: ChatConversationSummary }>(`${B}/channels/${channelId}/conversations`, title ? { title } : {}).then((r) => r.conversation),
  /** title / archived are shared with everyone in the DM; hidden ("Close tab") is mine only */
  updateConversation: (id: Id, patch: { title?: string; archived?: boolean; hidden?: boolean }) =>
    api.patch<{ conversation: ChatConversationSummary }>(`${B}/conversations/${id}`, patch).then((r) => r.conversation),
  /** PLQ-436: "Continue in Hive5": an imported Claude Code conversation goes on with the agent */
  continueImport: (id: Id) => api.post<{ conversation: ChatConversationSummary }>(`${B}/conversations/${id}/continue`, {}).then((r) => r.conversation),

  // ---- v3 (PLAN §15.1 p.2, p.5, p.6) ---------------------------------------------------------
  /** "Extend": restart the inactivity countdown of a temporary channel */
  extendChannel: (id: Id, ttlDays?: number) => api.post<{ channel: ChannelSummary }>(`${B}/channels/${id}/extend`, ttlDays ? { ttlDays } : {}).then((r) => r.channel),
  /** my notification level (null = default for the kind) */
  setNotificationLevel: (id: Id, level: ChannelNotificationLevel | null) => api.put<{ channel: ChannelSummary }>(`${B}/channels/${id}/notifications`, { level }).then((r) => r.channel),
  setThreadSubscription: (messageId: Id, state: ThreadSubscriptionState) =>
    api.put<{ subscription: ThreadSubscription }>(`${B}/messages/${messageId}/subscription`, { state }).then((r) => r.subscription),
  reminders: (status: ReminderListStatus) => api.get<ReminderList>(`${B}/reminders`, { query: { status } }),
  reminderSummary: () => api.get<ReminderSummary>(`${B}/reminders/summary`),
  createReminder: (body: { target: ReminderTarget; note?: string } & ReminderWhen) => api.post<{ reminder: Reminder }>(`${B}/reminders`, body).then((r) => r.reminder),
  snoozeReminder: (id: Id, when: ReminderWhen) => api.post<{ reminder: Reminder }>(`${B}/reminders/${id}/snooze`, when).then((r) => r.reminder),
  completeReminder: (id: Id) => api.post<{ reminder: Reminder }>(`${B}/reminders/${id}/complete`).then((r) => r.reminder),
  updateReminder: (id: Id, patch: { note?: string; remindAt?: string; status?: 'pending' | 'done' }) => api.patch<{ reminder: Reminder }>(`${B}/reminders/${id}`, patch).then((r) => r.reminder),
  deleteReminder: (id: Id) => api.delete<void>(`${B}/reminders/${id}`),
  /** heartbeat of this client (the server marks notifications `activeElsewhere`) */
  activity: (clientId: string) => api.post<void>(`${B}/activity`, { clientId }),
};
