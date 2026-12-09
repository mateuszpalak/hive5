import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { ArrowDown, CheckCheck, Hash, Lock, MessageSquare, MessageSquareText, Users } from 'lucide-react';
import type { Id, Mention } from '@hive/contracts';
import {
  adjacentUnread,
  api,
  channelIdFromPath,
  clientId,
  detectMac,
  editableHasText,
  GROUP,
  hasUnread,
  isDirectKind,
  isEditableTarget,
  isModalOpen,
  markdownToPlain,
  matchesShortcut,
  recordRecent,
  sidebarOrder,
  startActivityHeartbeat,
  useSession,
  ws,
  type PaletteItem,
  type PaletteSource,
  type PaletteSourceInput,
  type PaletteSourceResult,
} from '@/shell';
import { toast } from '@/ui';
import { chatApi, chatKeys } from './api';
import type { ChannelSummary, Directory } from './types';
import { chatPaletteMessages } from './palette.messages';

/**
 * PLQ-635 (PLQ-624): the chat's part of the ⌘K palette and of the global keyboard shortcuts, moved
 * out of the shell. The palette reads the chat module's cache (`chatKeys.channels` /
 * `chatKeys.directory`), so it shares the live unread counters with the sidebar.
 */

const { t } = chatPaletteMessages;

interface MessageHit {
  message: { id: Id; channelId: Id; threadId: Id | null; body: string; conversationId?: Id | null };
  channel: { id: Id; name: string; kind: string };
  snippet: string;
}

function usePaletteChannels(enabled = true) {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.channels(org.id), queryFn: chatApi.channels, staleTime: 30_000, enabled });
}

function usePaletteDirectory(enabled = true) {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.directory(org.id), queryFn: chatApi.directory, staleTime: 60_000, enabled });
}

/** `useChatChannels` from '@/shell' (Dashboard "First steps", search chips). */
export function useChatChannels() {
  const q = usePaletteChannels();
  return { data: q.data, isLoading: q.isLoading };
}

/** `useChatDirectory` from '@/shell' (the palette's search chips). */
export function useChatDirectory(enabled = true) {
  const q = usePaletteDirectory(enabled);
  return { data: q.data };
}

/**
 * Mark a conversation as read (Esc, palette command): POST …/read, then clear its counters in the
 * shared chat cache right away (the server also sends `chat.unread.changed`).
 */
export function useMarkChannelRead(): (channelId: Id) => Promise<void> {
  const qc = useQueryClient();
  const { org } = useSession();
  return useCallback(
    async (channelId: Id) => {
      const key = chatKeys.channels(org.id);
      const before = qc.getQueryData<ChannelSummary[]>(key);
      qc.setQueryData<ChannelSummary[]>(key, (prev) => prev?.map((c) => (c.id === channelId ? { ...c, unread: 0, mentions: 0 } : c)));
      try {
        // DMs with tabs (PLQ-407): the badge counts every tab, so all of them are marked read
        await api.post(`/api/chat/channels/${channelId}/read`, { allTabs: true });
      } catch (err) {
        if (before) qc.setQueryData(key, before);
        toast.error(t('palette.markReadFailed'), { description: err instanceof Error ? err.message : String(err) });
      }
    },
    [qc, org.id],
  );
}

export function dmTitle(c: ChannelSummary, me: Id, dir: Directory | undefined): string {
  if (!isDirectKind(c.kind)) return c.name;
  const others = (c.members ?? []).filter((m) => !(m.kind === 'user' && m.id === me));
  if (!others.length) return t('you');
  return others.map((m) => (m.kind === 'user' ? (dir?.users.find((u) => u.id === m.id)?.name ?? t('unknownUser')) : (dir?.agents.find((a) => a.id === m.id)?.name ?? t('agent')))).join(', ');
}

/** Channels, DMs, agents, message hits and the commands about the open conversation (⌘K, search mode). */
function useChatSearchItems({ open, messageQuery, filtered, pathname }: PaletteSourceInput): PaletteSourceResult {
  const { user, org, projects } = useSession();
  const channels = usePaletteChannels(open);
  const directory = usePaletteDirectory(open);
  const markRead = useMarkChannelRead();
  const messageKey = JSON.stringify(messageQuery);
  const messages = useQuery({
    queryKey: ['palette', 'messages', org.id, messageKey],
    queryFn: () => api.get<{ results: MessageHit[] }>('/api/chat/search', { query: { ...messageQuery, limit: filtered ? 12 : 5 } }).then((r) => r.results),
    enabled: messageQuery !== null,
    staleTime: 15_000,
  });

  const local = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    const dir = directory.data;
    for (const c of channels.data ?? []) {
      if (c.archivedAt) continue;
      const direct = isDirectKind(c.kind);
      const unread = direct ? Math.max(c.unread, c.mentions) : c.mentions || c.unread;
      if (direct) {
        out.push({ key: `dm:${c.id}`, kind: 'dm', label: dmTitle(c, user.id, dir), group: GROUP.dms, to: `/chat/${c.id}`, icon: c.kind === 'group_dm' ? Users : MessageSquare, unread });
      } else {
        out.push({
          key: `channel:${c.id}`,
          kind: 'channel',
          label: c.name,
          hint: projects.find((p) => p.id === c.projectId)?.name,
          keywords: c.topic ? [c.topic] : [],
          group: GROUP.channels,
          to: `/chat/${c.id}`,
          icon: c.kind === 'private' ? Lock : Hash,
          unread,
        });
      }
    }
    for (const a of dir?.agents ?? []) {
      out.push({
        key: `agent:${a.id}`,
        kind: 'agent',
        label: a.name,
        hint: a.role || undefined,
        keywords: [a.slug, 'agent'],
        group: GROUP.agents,
        to: `/agents/${a.id}`,
        avatar: { name: a.name, src: a.avatar, kind: 'agent' },
      });
    }
    return out;
  }, [channels.data, directory.data, user.id, projects]);

  // the commands about the open conversation: mark it read, jump to the next unread one
  const commands = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    const currentChannelId = channelIdFromPath(pathname);
    const list = sidebarOrder(channels.data ?? []);
    const current = list.find((c) => c.id === currentChannelId);
    if (current && hasUnread(current)) {
      out.push({
        key: 'cmd:core.mark-read',
        kind: 'command',
        label: t('palette.markRead'),
        keywords: ['przeczytane', 'mark read'],
        group: GROUP.commands,
        icon: CheckCheck,
        shortcut: 'escape',
        run: () => void markRead(current.id),
      });
    }
    const next = adjacentUnread(list, currentChannelId, 1);
    if (next) {
      out.push({
        key: 'cmd:core.next-unread',
        kind: 'command',
        label: t('palette.nextUnread'),
        keywords: ['nieprzeczytane', 'unread'],
        group: GROUP.commands,
        icon: ArrowDown,
        shortcut: 'alt+arrowdown',
        to: `/chat/${next.id}`,
      });
    }
    return out;
  }, [channels.data, pathname, markRead]);

  const hits = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    if (messageQuery === null) return out;
    const dir = directory.data;
    for (const h of messages.data ?? []) {
      const channel = channels.data?.find((c) => c.id === h.channel.id);
      const where = channel ? (isDirectKind(channel.kind) ? dmTitle(channel, user.id, dir) : `#${channel.name}`) : h.channel.name ? `#${h.channel.name}` : 'rozmowa';
      const search = new URLSearchParams({
        message: h.message.id,
        ...(h.message.threadId ? { thread: h.message.threadId } : {}),
        ...(h.message.conversationId ? { c: h.message.conversationId } : {}),
      });
      out.push({
        key: `msg:${h.message.id}`,
        kind: 'message',
        label: markdownToPlain(h.snippet) || markdownToPlain(h.message.body).slice(0, 80),
        hint: where,
        group: GROUP.messages,
        to: `/chat/${h.channel.id}?${search.toString()}`,
        icon: MessageSquareText,
        serverRanked: true,
      });
    }
    return out;
  }, [messageQuery, messages.data, channels.data, directory.data, user.id]);

  const items = useMemo(() => [...local, ...commands, ...hits], [local, commands, hits]);
  return { items, searching: messageQuery !== null && messages.isFetching };
}

/** People and agents to start a conversation with (⇧⌘K). */
function useNewMessageItems({ open }: PaletteSourceInput): PaletteSourceResult {
  const { user, org } = useSession();
  const directory = usePaletteDirectory(open);
  const items = useMemo<PaletteItem[]>(() => {
    const openDm = (member: Mention, label: string) => async (ctx: { navigate(to: string): void }) => {
      try {
        const { channel } = await api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [member] });
        recordRecent(org.id, { to: `/chat/${channel.id}`, label, kind: 'dm' });
        ctx.navigate(`/chat/${channel.id}`);
      } catch (err) {
        toast.error(t('palette.openFailed'), { description: err instanceof Error ? err.message : String(err) });
      }
    };
    const out: PaletteItem[] = [];
    for (const u of directory.data?.users ?? []) {
      if (u.id === user.id) continue;
      out.push({
        key: `person:${u.id}`,
        kind: 'person',
        label: u.name,
        hint: u.email,
        keywords: [u.email],
        group: GROUP.people,
        avatar: { name: u.name, src: u.avatarUrl, kind: 'user' },
        run: openDm({ kind: 'user', id: u.id }, u.name),
      });
    }
    for (const a of directory.data?.agents ?? []) {
      out.push({
        key: `person-agent:${a.id}`,
        kind: 'agent',
        label: a.name,
        hint: a.role || t('agent'),
        keywords: [a.slug, 'agent'],
        group: GROUP.agents,
        avatar: { name: a.name, src: a.avatar, kind: 'agent' },
        run: openDm({ kind: 'agent', id: a.id }, a.name),
      });
    }
    return out;
  }, [directory.data, user.id, org.id]);
  return { items };
}

export const chatPaletteSources: PaletteSource[] = [
  { id: 'chat.search', useItems: useChatSearchItems },
  { id: 'chat.new-message', mode: 'new-message', useItems: useNewMessageItems },
];

const IS_MAC = detectMac();

/** in-app navigation for paths that may carry a query string (`/chat/<id>?message=…`) */
function useNavigateTo(): (to: string) => void {
  const router = useRouter();
  return useCallback((to: string) => router.history.push(to), [router]);
}

/**
 * The chat's global shortcuts (PLAN §15.1 p.1): Alt+↑/↓ previous / next unread conversation, Esc
 * marks the open conversation as read. Mounted once with the chat module's background.
 */
export function ChatShortcuts() {
  const { project } = useSession();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const channels = usePaletteChannels();
  const markRead = useMarkChannelRead();
  const navigate = useNavigateTo();

  // the handler reads the latest values without re-binding on every render
  const state = useRef({ pathname, channels: channels.data, projectId: project?.id ?? null, markRead, navigate });
  state.current = { pathname, channels: channels.data, projectId: project?.id ?? null, markRead, navigate };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (isModalOpen()) return;
      const s = state.current;
      const up = matchesShortcut(e, 'alt+arrowup', IS_MAC);
      if (up || matchesShortcut(e, 'alt+arrowdown', IS_MAC)) {
        // in editors outside the chat ⌥↑/⌥↓ keep their text meaning (macOS: paragraph jump)
        if (isEditableTarget(e.target) && !s.pathname.startsWith('/chat')) return;
        e.preventDefault();
        const list = sidebarOrder(s.channels ?? [], s.projectId);
        const target = adjacentUnread(list, channelIdFromPath(s.pathname), up ? -1 : 1);
        if (target) s.navigate(`/chat/${target.id}`);
        else toast.info(t('shortcuts.noUnread'));
        return;
      }
      if (matchesShortcut(e, 'escape', IS_MAC)) {
        const channelId = channelIdFromPath(s.pathname);
        if (!channelId || editableHasText(e.target)) return;
        const channel = s.channels?.find((c) => c.id === channelId);
        if (!channel || !hasUnread(channel)) return;
        void s.markRead(channelId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return null;
}

/**
 * Activity heartbeat (PLAN §15.1 p.6): reports this window as actively used, so the server can hold
 * native notifications back on my other devices; also keeps WS presence (online / away) current.
 */
export function ActivityHeartbeat() {
  useEffect(
    () =>
      startActivityHeartbeat({
        heartbeat: () => void api.post('/api/chat/activity', { clientId }).catch(() => {}),
        presence: (status) => ws.send({ t: 'presence', status }),
        onReconnect: (fn) => {
          let prev = ws.status;
          return ws.onStatus(() => {
            if (ws.status === 'open' && prev !== 'open') fn();
            prev = ws.status;
          });
        },
      }),
    [],
  );
  return null;
}
