import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { Id, Reaction } from '@hive/contracts';
import { chatKeys } from './api';
import type { ChannelSummary, ChatMessage, MessagesPage, ThreadData } from './types';

export type MessagesData = InfiniteData<MessagesPage, string | undefined>;

const byTime = (a: ChatMessage, b: ChatMessage) => a.createdAt.localeCompare(b.createdAt);

/** Insert or replace by id; a server message also replaces its optimistic twin (metadata.clientId). */
export function upsertInList(list: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const clientId = typeof message.metadata?.['clientId'] === 'string' ? message.metadata['clientId'] : null;
  let found = false;
  const next: ChatMessage[] = [];
  for (const m of list) {
    if (m.id === message.id) {
      if (!found) next.push({ ...m, ...message, pending: false, failed: false });
      found = true;
    } else if (clientId && m.pending && m.metadata?.['clientId'] === clientId) {
      if (!found) next.push(message);
      found = true;
    } else next.push(m);
  }
  if (!found) next.push(message);
  return next.sort(byTime);
}

export function upsertInPages(data: MessagesData | undefined, message: ChatMessage): MessagesData | undefined {
  if (!data || data.pages.length === 0) return data;
  // already loaded in an older page?
  const idx = data.pages.findIndex((p) => p.messages.some((m) => m.id === message.id));
  const target = idx >= 0 ? idx : 0;
  const pages = data.pages.map((p, i) => (i === target ? { ...p, messages: upsertInList(p.messages, message) } : p));
  return { ...data, pages };
}

function mapPages(data: MessagesData | undefined, fn: (m: ChatMessage) => ChatMessage | null): MessagesData | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((p) => ({ ...p, messages: p.messages.map(fn).filter((m): m is ChatMessage => m !== null) })),
  };
}

function mapThread(data: ThreadData | undefined, fn: (m: ChatMessage) => ChatMessage | null): ThreadData | undefined {
  if (!data) return data;
  const root = fn(data.root) ?? { ...data.root, deletedAt: data.root.deletedAt ?? new Date().toISOString(), body: '' };
  return { root, replies: data.replies.map(fn).filter((m): m is ChatMessage => m !== null) };
}

/** Apply a created/updated message to every cache that shows it. */
export function applyMessage(qc: QueryClient, message: ChatMessage): void {
  if (message.threadId) {
    qc.setQueryData<ThreadData>(chatKeys.thread(message.threadId), (d) => (d ? { ...d, replies: upsertInList(d.replies, message) } : d));
    // v3 "Also send to the channel": the reply is also part of the channel timeline
    if (message.alsoSentToChannel) qc.setQueryData<MessagesData>(chatKeys.messages(message.channelId, message.conversationId), (d) => upsertInPages(d, message));
  } else {
    // PLQ-407: only the timeline of the message's tab
    qc.setQueryData<MessagesData>(chatKeys.messages(message.channelId, message.conversationId), (d) => upsertInPages(d, message));
    qc.setQueryData<ThreadData>(chatKeys.thread(message.id), (d) => (d ? { ...d, root: { ...d.root, ...message } } : d));
  }
}

/** Patch a message in place (streaming text, reactions) wherever it is cached. */
export function patchMessage(qc: QueryClient, channelId: Id, messageId: Id, patch: (m: ChatMessage) => ChatMessage): void {
  const fn = (m: ChatMessage) => (m.id === messageId ? patch(m) : m);
  // every tab of the channel (events carry the channel only)
  qc.setQueriesData<MessagesData>({ queryKey: chatKeys.messagesAll(channelId) }, (d) => mapPages(d, fn));
  for (const [key, data] of qc.getQueriesData<ThreadData>({ queryKey: ['chat', 'thread'] })) {
    if (data && (data.root.id === messageId || data.replies.some((r) => r.id === messageId))) qc.setQueryData(key, mapThread(data, fn));
  }
}

export function removeMessage(qc: QueryClient, channelId: Id, messageId: Id, threadId: Id | null): void {
  const drop = (m: ChatMessage) => (m.id === messageId ? (m.replyCount > 0 ? { ...m, deletedAt: new Date().toISOString(), body: '', reactions: [] } : null) : m);
  qc.setQueriesData<MessagesData>({ queryKey: chatKeys.messagesAll(channelId) }, (d) => mapPages(d, drop));
  if (threadId) qc.setQueryData<ThreadData>(chatKeys.thread(threadId), (d) => mapThread(d, (m) => (m.id === messageId ? null : m)));
  // a reply also sent to the channel disappears from the channel too
  if (threadId) qc.setQueriesData<MessagesData>({ queryKey: chatKeys.messagesAll(channelId) }, (d) => mapPages(d, (m) => (m.id === messageId && m.threadId ? null : m)));
  qc.setQueryData<ThreadData>(chatKeys.thread(messageId), (d) => (d ? { ...d, root: { ...d.root, deletedAt: new Date().toISOString(), body: '' } } : d));
}

export function setReactions(qc: QueryClient, channelId: Id, messageId: Id, reactions: Reaction[]): void {
  patchMessage(qc, channelId, messageId, (m) => ({ ...m, reactions }));
}

/** Optimistic reaction toggle for `userId`. */
export function toggleReactionLocal(reactions: Reaction[], emoji: string, userId: Id): Reaction[] {
  const existing = reactions.find((r) => r.emoji === emoji);
  if (!existing) return [...reactions, { emoji, userIds: [userId] }];
  const has = existing.userIds.includes(userId);
  const userIds = has ? existing.userIds.filter((u) => u !== userId) : [...existing.userIds, userId];
  return userIds.length ? reactions.map((r) => (r.emoji === emoji ? { ...r, userIds } : r)) : reactions.filter((r) => r.emoji !== emoji);
}

export function patchChannel(qc: QueryClient, orgId: Id, channelId: Id, patch: (c: ChannelSummary) => ChannelSummary): void {
  qc.setQueryData<ChannelSummary[]>(chatKeys.channels(orgId), (list) => list?.map((c) => (c.id === channelId ? patch(c) : c)));
}
