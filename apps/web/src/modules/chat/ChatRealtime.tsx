import { useEffect, useRef } from 'react';
import './types';
import { useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { platform, useSession, useWsEvent, useWsStatus } from '@/shell';
import { chatApi, chatKeys } from './api';
import { applyMessage, patchChannel, patchMessage, removeMessage, setReactions } from './cache';
import { useChatBadge } from './hooks';
import { bumpActivity } from './ttl';
import { activeChannel, setAgentActivity } from './store';
import type { ChannelSummary, ChatMessage, ThreadData } from './types';

/**
 * Mounted once in the authenticated shell: keeps chat caches in sync with WS events, bumps unread
 * counters, marks the visible channel read and mirrors the unread badge to the platform
 * (dock / taskbar / tab title).
 */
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

  // after a reconnect we may have missed events — refetch what is on screen
  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current !== 'open' && status === 'open' && prevStatus.current !== 'idle') void qc.invalidateQueries({ queryKey: chatKeys.all });
    prevStatus.current = status;
  }, [status, qc]);

  const channelsKey = chatKeys.channels(org.id);
  const known = (channelId: Id) => qc.getQueryData<ChannelSummary[]>(channelsKey)?.some((c) => c.id === channelId) ?? false;

  const scheduleRead = (channelId: Id) => {
    const timers = readTimers.current;
    clearTimeout(timers.get(channelId));
    timers.set(
      channelId,
      setTimeout(() => {
        timers.delete(channelId);
        void chatApi.markRead(channelId).catch(() => {});
      }, 600),
    );
  };

  useWsEvent('chat.message.created', ({ message }) => {
    const m = message as ChatMessage;
    applyMessage(qc, m);
    if (m.metadata?.['streaming'] === true) return;
    const mine = m.author.kind === 'user' && m.author.id === user.id;
    if (!known(m.channelId)) {
      // a conversation we were just added to (e.g. a new DM)
      void qc.invalidateQueries({ queryKey: channelsKey });
      return;
    }
    // temporary channels: people and agents talking restart the countdown (system notices do not)
    patchChannel(qc, org.id, m.channelId, (c) => {
      const next = { ...c, lastMessageAt: m.createdAt };
      return m.author.kind === 'system' ? next : bumpActivity(next, m.createdAt);
    });
    if (mine) return;
    const visible = activeChannel.get() === m.channelId && platform.isForeground();
    if (visible) {
      scheduleRead(m.channelId);
      return;
    }
    // attribution mentions of workflows / automations (`auto`) are not mentions
    const mentionsMe = m.mentions.some((x) => x.kind === 'user' && x.id === user.id && !x.auto);
    patchChannel(qc, org.id, m.channelId, (c) => ({
      ...c,
      unread: c.unread + (m.threadId && !m.alsoSentToChannel ? 0 : 1),
      mentions: c.mentions + (mentionsMe ? 1 : 0),
    }));
  });

  useWsEvent('chat.message.updated', ({ message }) => applyMessage(qc, message as ChatMessage));

  useWsEvent('chat.message.streaming', ({ channelId, messageId, text, done }) => {
    patchMessage(qc, channelId, messageId, (m) => ({ ...m, body: text, metadata: { ...m.metadata, streaming: !done } }));
    if (done) setAgentActivity(messageId, null);
  });

  useWsEvent('chat.agent.activity', ({ messageId, activity }) => setAgentActivity(messageId, activity));

  useWsEvent('chat.message.deleted', ({ channelId, messageId, threadId }) => removeMessage(qc, channelId, messageId, threadId));

  useWsEvent('chat.reaction.changed', ({ channelId, messageId, reactions }) => setReactions(qc, channelId, messageId, reactions));

  useWsEvent('chat.unread.changed', ({ channelId, unread, mentions }) => patchChannel(qc, org.id, channelId, (c) => ({ ...c, unread, mentions })));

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
    qc.setQueryData<ThreadData>(chatKeys.thread(subscription.threadId), (d) =>
      d ? { ...d, subscription: { state: subscription.state, explicit: d.subscription?.explicit ?? false } } : d,
    );
  });
  // reminders are private: these events only reach the owner
  const refreshReminders = () => void qc.invalidateQueries({ queryKey: chatKeys.remindersAll(org.id) });
  useWsEvent('reminder.changed', refreshReminders);
  useWsEvent('reminder.fired', refreshReminders);
  useWsEvent('agent.created', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('agent.updated', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  useWsEvent('org.member.added', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));
  // names and avatars of people come from the directory
  useWsEvent('user.profile.changed', () => void qc.invalidateQueries({ queryKey: chatKeys.directory(org.id) }));

  useEffect(() => {
    const timers = readTimers.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  return null;
}
