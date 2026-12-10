import { useEffect, useRef } from 'react';
import './types';
import { useQueryClient } from '@tanstack/react-query';
import { chatPreviewText, type ChatLastMessage, type Id } from '@hive/contracts';
import { platform, useSession, useWsEvent, useWsStatus } from '@/shell';
import { chatApi, chatKeys } from './api';
import { applyMessage, patchChannel, patchMessage, removeMessage, setReactions } from './cache';
import { useChatBadge } from './hooks';
import { bumpActivity } from './ttl';
import { activeChannel, activeConversation, setAgentActivity, setAgentBatching } from './store';
import type { ChannelSummary, ChatMessage, Directory, ThreadData } from './types';

function lastMessageOf(m: ChatMessage): ChatLastMessage {
  return { id: m.id, author: m.author, text: chatPreviewText(m.body), attachments: m.attachments.length, createdAt: m.createdAt };
}

export function ChatRealtime() {
  const qc = useQueryClient();
  const { org, user } = useSession();
  const badge = useChatBadge();
  const status = useWsStatus();
  const readTimers = useRef(new Map<Id, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    void platform.setBadge(badge);
  }, [badge]);
  useEffect(() => () => void platform.setBadge(0), []);

  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current !== 'open' && status === 'open' && prevStatus.current !== 'idle') void qc.invalidateQueries({ queryKey: chatKeys.all });
    prevStatus.current = status;
  }, [status, qc]);

  const channelsKey = chatKeys.channels(org.id);
  const known = (channelId: Id) => qc.getQueryData<ChannelSummary[]>(channelsKey)?.some((c) => c.id === channelId) ?? false;

  const scheduleRead = (channelId: Id, conversationId: Id | null) => {
    const timers = readTimers.current;
    const key = `${channelId}:${conversationId ?? ''}`;
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void chatApi.markRead(channelId, undefined, conversationId).catch(() => {});
      }, 600),
    );
  };
  const refreshTabs = (channelId: Id) => void qc.invalidateQueries({ queryKey: chatKeys.conversations(channelId) });

  useWsEvent('chat.message.created', ({ message }) => {
    const m = message as ChatMessage;
    applyMessage(qc, m);
    if (m.metadata?.['streaming'] === true) return;
    const mine = m.author.kind === 'user' && m.author.id === user.id;
    if (!known(m.channelId)) {
      void qc.invalidateQueries({ queryKey: channelsKey });
      return;
    }
    patchChannel(qc, org.id, m.channelId, (c) => {
      const preview = m.author.kind !== 'system' && (!m.threadId || m.alsoSentToChannel) ? { lastMessage: lastMessageOf(m) } : {};
      const next = { ...c, lastMessageAt: m.createdAt, ...preview };
      return m.author.kind === 'system' ? next : bumpActivity(next, m.createdAt);
    });
    if (m.conversationId || qc.getQueryData(chatKeys.conversations(m.channelId))) refreshTabs(m.channelId);
    if (mine) return;
    const visible = activeChannel.get() === m.channelId && activeConversation.get() === (m.conversationId ?? null) && platform.isForeground();
    if (visible) {
      scheduleRead(m.channelId, m.conversationId ?? null);
      return;
    }
    const mentionsMe = m.mentions.some((x) => x.kind === 'user' && x.id === user.id && !x.auto);
    patchChannel(qc, org.id, m.channelId, (c) => ({
      ...c,
      unread: c.unread + (m.threadId && !m.alsoSentToChannel ? 0 : 1),
      mentions: c.mentions + (mentionsMe ? 1 : 0),
    }));
  });

  useWsEvent('chat.message.updated', ({ message }) => {
    const m = message as ChatMessage;
    applyMessage(qc, m);
    patchChannel(qc, org.id, m.channelId, (c) => (c.lastMessage?.id === m.id ? { ...c, lastMessage: lastMessageOf(m) } : c));
  });

  useWsEvent('chat.message.streaming', ({ channelId, messageId, text, done }) => {
    patchMessage(qc, channelId, messageId, (m) => ({ ...m, body: text, metadata: { ...m.metadata, streaming: !done } }));
    if (done) patchChannel(qc, org.id, channelId, (c) => (c.lastMessage?.id === messageId ? { ...c, lastMessage: { ...c.lastMessage, text: chatPreviewText(text) } } : c));
    if (done) setAgentActivity(messageId, null);
  });

  useWsEvent('chat.agent.activity', ({ channelId, messageId, activity, runId }) => {
    setAgentActivity(messageId, activity);
    if (runId) patchMessage(qc, channelId, messageId, (m) => (m.metadata?.['runId'] === runId ? m : { ...m, metadata: { ...m.metadata, runId } }));
  });

  useWsEvent('chat.agent.batching', (e) => setAgentBatching(e));

  useWsEvent('chat.message.deleted', ({ channelId, messageId, threadId }) => {
    removeMessage(qc, channelId, messageId, threadId);
    if (qc.getQueryData<ChannelSummary[]>(channelsKey)?.some((c) => c.id === channelId && c.lastMessage?.id === messageId)) void qc.invalidateQueries({ queryKey: channelsKey });
  });

  useWsEvent('chat.reaction.changed', ({ channelId, messageId, reactions }) => setReactions(qc, channelId, messageId, reactions));

  useWsEvent('chat.unread.changed', ({ channelId, unread, mentions }) => {
    patchChannel(qc, org.id, channelId, (c) => ({ ...c, unread, mentions }));
    if (qc.getQueryData(chatKeys.conversations(channelId))) refreshTabs(channelId);
  });
  useWsEvent('chat.conversation.created', ({ conversation }) => refreshTabs(conversation.channelId));
  useWsEvent('chat.conversation.updated', ({ conversation }) => refreshTabs(conversation.channelId));
  useWsEvent('chat.conversation.deleted', ({ channelId, conversationId }) => {
    qc.removeQueries({ queryKey: chatKeys.messages(channelId, conversationId) });
    refreshTabs(channelId);
    void qc.invalidateQueries({ queryKey: channelsKey });
  });

  const refreshChannel = (channelId: Id) => {
    void qc.invalidateQueries({ queryKey: channelsKey });
    void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) });
    void qc.invalidateQueries({ queryKey: chatKeys.members(channelId) });
    void qc.invalidateQueries({ queryKey: ['chat', 'browse', org.id] });
  };
  useWsEvent('chat.channel.created', ({ channel }) => refreshChannel(channel.id));
  useWsEvent('chat.channel.updated', ({ channel }) => refreshChannel(channel.id));
  useWsEvent('chat.channel.member.added', ({ member }) => refreshChannel(member.channelId));
  useWsEvent('chat.channel.member.removed', ({ channelId }) => refreshChannel(channelId));
  useWsEvent('chat.channel.expired', ({ channelId }) => refreshChannel(channelId));
  useWsEvent('chat.channel.notifications.changed', ({ channelId, userId, level }) => {
    if (userId === user.id) patchChannel(qc, org.id, channelId, (c) => ({ ...c, notificationLevel: level }));
  });
  useWsEvent('chat.thread.subscription.changed', ({ subscription }) => {
    if (subscription.userId !== user.id) return;
    qc.setQueryData<ThreadData>(chatKeys.thread(subscription.threadId), (d) => (d ? { ...d, subscription: { state: subscription.state, explicit: d.subscription?.explicit ?? false } } : d));
  });
  const refreshReminders = () => void qc.invalidateQueries({ queryKey: chatKeys.remindersAll(org.id) });
  useWsEvent('reminder.changed', refreshReminders);
  useWsEvent('reminder.fired', refreshReminders);
  useWsEvent('agent.created', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('agent.updated', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('agent.status.changed', ({ agentId, status }) =>
    qc.setQueryData<Directory>(chatKeys.directory(org.id), (d) => (d ? { ...d, agents: d.agents.map((a) => (a.id === agentId ? { ...a, status } : a)) } : d)),
  );
  useWsEvent('agent.status_line.changed', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('org.member.added', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('user.profile.changed', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));

  useEffect(() => {
    const timers = readTimers.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  return null;
}
