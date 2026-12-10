import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ChevronDown, Eye, Hash, Lock, MessageCircle, MoreHorizontal, Search, Users } from 'lucide-react';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { composerTargetKey, HandoffDialog, ModuleSlot, platform, TopBarSlot, useServerCapability, useSession, useTyping, useWsTopic, detectMac, isModalOpen, matchesShortcut } from '@/shell';
import { Avatar, AvatarStack, Button, cn, ConfirmDialog, Dialog, EmptyState, FullPageSpinner, Menu, PlushArt, StatusText, agentStatus, personStatus, toast } from '@/ui';
import { welcomeArt } from './welcome-art';
import { ApiError } from '@/shell';
import { chatApi, chatKeys } from './api';
import { patchChannel } from './cache';
import { filesFromDataTransfer, hasFiles } from './attachments/files';
import { Composer, type ComposerHandle } from './components/Composer';
import { CLOSE_TAB_KEYS, ConversationTabs, NEW_TAB_KEYS, openTabs } from './components/ConversationTabs';
import { conversationLabel, tabAfterClose, tabAt, tabUnread } from './conversations';
import { MessageList } from './components/MessageList';
import { ContinuedImportLine, ImportedConversationBar } from './components/ImportedConversationBar';
import { ConversationStateBar } from './components/ConversationStateBar';
import { NotificationMenu } from './components/NotificationMenu';
import { TtlCountdown } from './components/TtlCountdown';
import { ThreadPanel } from './components/ThreadPanel';
import { ChatProfileLink } from './components/ProfileLink';
import { ChatProfileDialog } from './components/ChatProfileDialog';
import { TypingLine } from './components/TypingLine';
import { ChannelOptions } from './panel/ChannelOptions';
import { MembersDialog } from './panel/ConversationMembers';
import { LeaveConversationDialog } from './panel/LeaveConversation';
import { chatComponentMessages } from './components/messages';
import { showChatProfile } from './profile-panel';
import { CreateTaskDialog } from './dialogs/CreateTaskDialog';
import { SaveKnowledgeDialog } from './dialogs/SaveKnowledgeDialog';
import { SearchDialog } from './dialogs/SearchDialog';
import { channelTitle, dmPeer, groupMembers, isDirect } from './format';
import { useChannelDetails, useChannels, useChannelSummary, useConversations, useDirectory, useLookup, useMessages } from './hooks';
import { activeChannel, activeConversation, lastChannel, lastTab, rememberChannel, rememberTab, useAgentBatching } from './store';
import { afterDaysLabel } from './ttl';
import type { ChannelSummary, ChatMessage, ConversationList } from './types';
import { useChatActions, usePostMessage, useSendMessage } from './useChatActions';
import { stoppableRuns, stopTitle, useComposerCommands } from './composer-commands';
import { chatViewMessages } from './view.messages';
import { headerMenuItems, usePhoneWidth } from './header-menu';
import { CHAT_COLUMN } from './appearance/appearance';

const { t, rich } = chatViewMessages;

/** /chat: open the last visited (or default) conversation. */
export function ChatIndexPage() {
  const { org } = useSession();
  const { data, isLoading, isError } = useChannels();
  if (isLoading) return <FullPageSpinner />;
  if (isError || !data) return <EmptyState className="h-full" icon={<MessageCircle />} title={t('loadFailed')} description={t('loadFailedHint')} />;
  const last = lastChannel(org.id);
  const target = data.find((c) => c.id === last) ?? data.find((c) => c.isDefault) ?? data[0];
  if (!target) return <EmptyState className="h-full" icon={<MessageCircle />} title={t('noConversations')} description={t('noConversationsHint')} />;
  return <Navigate to="/chat/$channelId" params={{ channelId: target.id }} replace />;
}

type ChatSearch = { c?: string; thread?: string; message?: string };

const IS_MAC = detectMac();

/** don't pop the on-screen keyboard on phones when a conversation opens */
const isWide = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 768px)').matches;

export function ChannelPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  return <ChannelView key={channelId} channelId={channelId} />;
}

function ChannelIcon({ channel, me, size = 'sm' }: { channel: ChannelSummary; me: Id; size?: 'xs' | 'sm' | 'xl' }) {
  const { data } = useDirectory();
  const icon = size === 'xs' ? 'size-4 text-current' : size === 'xl' ? 'size-7 text-muted' : 'size-5 text-muted';
  if (channel.kind === 'public') return <Hash className={icon} />;
  if (channel.kind === 'private') return <Lock className={icon} />;
  const peer = dmPeer(channel, me);
  if (!peer) {
    // PLQ-628: a group DM shows its members' faces, overlapping (the header pill, the tab bar, the intro)
    const group = groupMembers(channel, me, data);
    if (group.length) return <AvatarStack members={group} size={size === 'xl' ? 'md' : size} />;
    return <Users className={icon} />;
  }
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? t('agent')} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size={size} />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size={size} />;
}

function ChannelView({ channelId }: { channelId: Id }) {
  const { org, user, hasRole } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ChatSearch;
  const details = useChannelDetails(channelId);
  const listed = useChannelSummary(channelId);
  const channel = listed ?? details.data?.channel;
  const directory = useDirectory().data;
  const lookup = useLookup();
  // PLQ-407: tabs of a private conversation (`?c=`; none = the main tab "Main")
  const conversationId = search.c ?? null;
  // PLQ-421: a server without `dm-tabs` has no conversations endpoint: no tab bar (the update banner says why)
  const dmTabs = useServerCapability('dm-tabs') !== false;
  const tabsEnabled = Boolean(dmTabs && channel && isDirect(channel) && channel.isMember);
  const tabs = useConversations(channelId, tabsEnabled);
  const tabList = tabs.data;
  const currentTab = conversationId ? tabList?.conversations.find((c) => c.id === conversationId) : undefined;
  const messages = useMessages(channelId, conversationId);
  const typing = useTyping(channelId);
  const batching = useAgentBatching(channelId, null, conversationId);
  const send = useSendMessage(channelId, null, { conversationId });
  // a channel's options (PLQ-464): a dialog from the header's name and "…" menu (D61); DMs have none (D75)
  const [detailsOpen, setDetailsOpen] = useState(false);
  // D75: the members, from the header's Members button (channels, group DMs)
  const [membersOpen, setMembersOpen] = useState(false);
  const [leavingDm, setLeavingDm] = useState(false);
  const phone = usePhoneWidth();
  useEffect(() => {
    setDetailsOpen(false);
    setMembersOpen(false);
    setLeavingDm(false);
  }, [channelId]);
  const [handoff, setHandoff] = useState<{ prompt: string; agentId: Id | null } | null>(null);
  const post = usePostMessage(channelId, null, { conversationId });
  const [searching, setSearching] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);
  const [dropping, setDropping] = useState(false);

  const isMember = channel?.isMember ?? false;
  // read position of each tab when it was opened (before we mark it read)
  const openedLastRead = useRef(new Map<string, string | null>());
  const tabKey = conversationId ?? 'main';
  if (!openedLastRead.current.has(tabKey)) {
    if (!conversationId && channel) openedLastRead.current.set(tabKey, channel.lastReadAt);
    else if (conversationId && tabList) openedLastRead.current.set(tabKey, tabUnread(tabList, conversationId).lastReadAt);
  }
  const lastReadAt = openedLastRead.current.get(tabKey) ?? null;
  useWsTopic(channel && !isMember ? `channel:${channelId}` : null);

  // active channel + remember it
  useEffect(() => {
    activeChannel.set(channelId);
    rememberChannel(org.id, channelId);
    return () => {
      if (activeChannel.get() === channelId) activeChannel.set(null);
    };
  }, [channelId, org.id]);

  useEffect(() => {
    activeConversation.set(conversationId);
    if (tabsEnabled) rememberTab(channelId, conversationId);
    return () => {
      if (activeConversation.get() === conversationId) activeConversation.set(null);
    };
  }, [channelId, conversationId, tabsEnabled]);

  // mark read while visible; in a DM only the tab on screen
  const tabCounts = tabUnread(tabList, conversationId);
  const unread = tabsEnabled ? tabCounts.unread + tabCounts.mentions : (channel?.unread ?? 0) + (channel?.mentions ?? 0);
  const markRead = useCallback(() => {
    if (!isMember || !platform.isForeground()) return;
    if (!tabsEnabled) {
      patchChannel(qc, org.id, channelId, (c) => ({ ...c, unread: 0, mentions: 0 }));
      void chatApi.markRead(channelId).catch(() => {});
      return;
    }
    qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) =>
      d
        ? conversationId
          ? { ...d, conversations: d.conversations.map((c) => (c.id === conversationId ? { ...c, unread: 0, mentions: 0 } : c)) }
          : { ...d, main: { ...d.main, unread: 0, mentions: 0 } }
        : d,
    );
    void chatApi
      .markRead(channelId, undefined, conversationId)
      .then((r) => patchChannel(qc, org.id, channelId, (c) => ({ ...c, unread: r.unread, mentions: r.mentions })))
      .catch(() => {});
  }, [qc, org.id, channelId, isMember, tabsEnabled, conversationId]);
  useEffect(() => {
    if (unread > 0) markRead();
  }, [unread, markRead]);
  useEffect(() => {
    markRead();
    const onVisible = () => document.visibilityState === 'visible' && markRead();
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [markRead]);

  const openThread = useCallback(
    (m: ChatMessage) => void navigate({ to: '/chat/$channelId', params: { channelId }, search: { thread: m.threadId ?? m.id, ...(m.conversationId ? { c: m.conversationId } : {}) } } as never),
    [navigate, channelId],
  );
  const closeThread = () => void navigate({ to: '/chat/$channelId', params: { channelId }, search: conversationId ? { c: conversationId } : {} } as never);

  const selectTab = useCallback(
    (id: Id | null, opts: { replace?: boolean } = {}) =>
      void navigate({ to: '/chat/$channelId', params: { channelId }, search: id ? { c: id } : {}, ...(opts.replace ? { replace: true } : {}) } as never),
    [navigate, channelId],
  );
  const refreshTabs = () => void qc.invalidateQueries({ queryKey: chatKeys.conversations(channelId) });
  const openIds = useMemo(() => openTabs(tabList, conversationId).map((c) => c.id), [tabList, conversationId]);
  const createTab = useMutation({
    mutationFn: () => chatApi.createConversation(channelId),
    onSuccess: (c) => {
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: [...d.conversations.filter((x) => x.id !== c.id), c] } : d));
      refreshTabs();
      selectTab(c.id);
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    onError: (err) => toast.error(t('newTabFailed'), { description: (err as Error).message }),
  });
  const updateTab = useMutation({
    mutationFn: (v: { conversation: ChatConversationSummary; patch: { title?: string; archived?: boolean; hidden?: boolean } }) => chatApi.updateConversation(v.conversation.id, v.patch),
    // the bar reacts right away (closing, archiving, renaming); the server answer replaces it
    onMutate: ({ conversation, patch }) => {
      const local: Partial<ChatConversationSummary> = {
        ...(patch.title !== undefined ? { title: patch.title.trim() || conversation.title } : {}),
        ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date().toISOString() : null, hidden: patch.archived } : {}),
      };
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: d.conversations.map((x) => (x.id === conversation.id ? { ...x, ...local } : x)) } : d));
    },
    onSettled: (_c, err) => err && refreshTabs(),
    onSuccess: (c) => {
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: d.conversations.map((x) => (x.id === c.id ? c : x)) } : d));
      refreshTabs();
    },
    onError: (err) => toast.error(t('tabChangeFailed'), { description: (err as Error).message }),
  });
  // PLQ-436: "Continue in Hive5" on a tab imported from Claude Code
  const continueImport = useMutation({
    mutationFn: (id: Id) => chatApi.continueImport(id),
    onSuccess: (c) => {
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: d.conversations.map((x) => (x.id === c.id ? c : x)) } : d));
      refreshTabs();
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    onError: (err) => toast.error(t('continueFailed'), { description: (err as Error).message }),
  });
  const closeTab = useCallback(
    (c: ChatConversationSummary) => {
      if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id));
      updateTab.mutate({ conversation: c, patch: { hidden: true } });
    },
    [conversationId, openIds, selectTab, updateTab],
  );
  const archiveTab = (c: ChatConversationSummary) => {
    if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id));
    updateTab.mutate(
      { conversation: c, patch: { archived: true } },
      {
        onSuccess: () => toast.success(t('tabArchived', { name: conversationLabel(c) }), { description: t('tabArchivedHint'), action: { label: t('undo'), onClick: () => reopenTab(c) } }),
      },
    );
  };
  const reopenTab = (c: ChatConversationSummary) => {
    updateTab.mutate({ conversation: c, patch: { archived: false, hidden: false } });
    selectTab(c.id);
  };
  // PLQ-638 (D88): delete a tab for good, after the confirmation; then the tab to its left or "Main"
  const [deletingTab, setDeletingTab] = useState<ChatConversationSummary | null>(null);
  const deleteTab = useMutation({
    mutationFn: (c: ChatConversationSummary) => chatApi.deleteConversation(c.id),
    onSuccess: (_r, c) => {
      deletedHere.current = c.id;
      if (c.id === conversationId) selectTab(tabAfterClose(openIds, c.id), { replace: true });
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: d.conversations.filter((x) => x.id !== c.id) } : d));
      qc.removeQueries({ queryKey: chatKeys.messages(channelId, c.id) });
      refreshTabs();
      setDeletingTab(null);
      toast.success(t('deleteTab.done', { name: conversationLabel(c) }));
    },
    onError: (err) => toast.error(t('deleteTab.failed'), { description: (err as Error).message }),
  });
  // the tab on screen was deleted (here or in another window): go to "Main"
  const listedIds = useRef<Set<Id> | null>(null);
  const deletedHere = useRef<Id | null>(null);
  useEffect(() => {
    if (!tabList) return;
    const ids = new Set(tabList.conversations.map((c) => c.id));
    if (conversationId && listedIds.current?.has(conversationId) && !ids.has(conversationId) && deletedHere.current !== conversationId) selectTab(null, { replace: true });
    listedIds.current = ids;
  }, [tabList, conversationId, selectTab]);

  // a link to a message (notification, search, inbox, reminder) opens the tab it belongs to
  const linkTarget = !search.c ? (search.message ?? search.thread ?? null) : null;
  useEffect(() => {
    if (!linkTarget || !tabsEnabled) return;
    let cancelled = false;
    chatApi
      .message(linkTarget)
      .then((m) => {
        if (!cancelled && m.channelId === channelId && m.conversationId)
          void navigate({ to: '/chat/$channelId', params: { channelId }, search: { ...search, c: m.conversationId }, replace: true } as never);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkTarget, tabsEnabled, channelId]);

  // coming back to a DM reopens the tab I had open; an unknown tab falls back to the main one
  const restored = useRef(false);
  useEffect(() => {
    if (!tabList || restored.current) return;
    restored.current = true;
    if (conversationId && !tabList.conversations.some((c) => c.id === conversationId)) {
      selectTab(null, { replace: true });
      return;
    }
    if (conversationId || linkTarget) return;
    const last = lastTab(channelId);
    if (last && tabList.conversations.some((c) => c.id === last && !c.hidden && !c.archivedAt)) selectTab(last, { replace: true });
  }, [tabList, conversationId, linkTarget, channelId, selectTab]);

  // ⌘⌥T new tab · ⌘⌥W close tab · ⌘⌥1–9 switch (⌘T / ⌘W / ⌘1–9 belong to the browser)
  const keys = useRef({ openIds, conversationId, currentTab, canCreate: false, create: () => {}, close: closeTab, select: selectTab });
  keys.current = { openIds, conversationId, currentTab, canCreate: tabsEnabled && !channel?.archivedAt && !createTab.isPending, create: () => createTab.mutate(), close: closeTab, select: selectTab };
  useEffect(() => {
    if (!tabsEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isModalOpen()) return;
      const k = keys.current;
      if (matchesShortcut(e, NEW_TAB_KEYS, IS_MAC)) {
        e.preventDefault();
        if (k.canCreate) k.create();
        return;
      }
      if (matchesShortcut(e, CLOSE_TAB_KEYS, IS_MAC)) {
        e.preventDefault();
        if (k.currentTab) k.close(k.currentTab);
        return;
      }
      for (let n = 1; n <= 9; n++) {
        if (!matchesShortcut(e, `mod+alt+${n}`, IS_MAC)) continue;
        e.preventDefault();
        const target = n === 9 && k.openIds.length > 0 ? k.openIds[k.openIds.length - 1]! : tabAt(k.openIds, n);
        if (target !== undefined && target !== k.conversationId) k.select(target);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tabsEnabled]);
  const { actions, dialogs } = useChatActions({ onReply: openThread });
  // agents of a channel (their skills in the "/" menu); DMs carry their members
  const channelMembers = useQuery({
    queryKey: chatKeys.members(channelId),
    queryFn: () => chatApi.members(channelId),
    enabled: Boolean(channel && !isDirect(channel) && channel.isMember && !channel.archivedAt),
    staleTime: 300_000,
  });

  const restore = useMutation({
    mutationFn: () => chatApi.updateChannel(channelId, { archived: false }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) });
      toast.success(t('restored', { name: c.name }));
    },
    onError: (err) => toast.error(t('restoreFailed'), { description: (err as Error).message }),
  });

  const join = useMutation({
    mutationFn: () => chatApi.join(channelId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) });
    },
    onError: (err) => toast.error(t('joinFailed'), { description: (err as Error).message }),
  });

  const flat = useMemo(() => [...(messages.data?.pages ?? [])].reverse().flatMap((p) => p.messages), [messages.data]);
  const peerAgent = channel ? dmPeer(channel, user.id) : null;
  // U1: agents working on a turn I started (or any, for moderators): Send becomes "Stop"
  const moderator = hasRole('admin') || (details.data?.canManage ?? false);
  const writable = details.data?.canWrite ?? Boolean(channel?.isMember && !channel.archivedAt);
  const runs = useMemo(() => (writable ? stoppableRuns(flat, user.id, moderator) : []), [writable, flat, user.id, moderator]);
  const stopRuns = useCallback(() => runs.forEach((m) => actions.onCancelAgent(m)), [runs, actions]);
  const commands = useComposerCommands({
    channel,
    directory,
    memberAgentIds:
      channel && isDirect(channel) ? (channel.members ?? []).filter((m) => m.kind === 'agent').map((m) => m.id) : (channelMembers.data ?? []).filter((m) => m.kind === 'agent').map((m) => m.id),
    dmAgentId: peerAgent?.kind === 'agent' ? peerAgent.id : null,
    messages: flat,
    post,
    openTask: dialogs.setTaskFor,
    openHandoff: setHandoff,
    onStop: runs.length ? stopRuns : null,
  });

  if (details.isError && !listed) {
    const notFound = details.error instanceof ApiError && (details.error.code === 'not_found' || details.error.code === 'forbidden');
    return (
      <EmptyState
        className="h-full"
        icon={<MessageCircle />}
        title={notFound ? t('notFound') : t('conversationLoadFailed')}
        description={notFound ? t('notFoundHint') : (details.error as Error).message}
        action={<Button onClick={() => void navigate({ to: '/chat' })}>{t('backToChat')}</Button>}
      />
    );
  }
  if (!channel) return <FullPageSpinner />;

  const direct = isDirect(channel);
  const title = channelTitle(channel, user.id, lookup);
  const canWrite = details.data?.canWrite ?? (isMember && !channel.archivedAt);
  const canManage = details.data?.canManage ?? false;
  const canModerate = hasRole('admin') || canManage;
  const peer = dmPeer(channel, user.id);
  // PLQ-628: a group DM with others in it shows their stacked faces, without the round icon tile
  const grouped = !peer && direct && groupMembers(channel, user.id, directory).length > 0;
  const agentPeer = peer?.kind === 'agent' ? directory?.agents.find((a) => a.id === peer.id) : undefined;
  // F11: the DM header says what the other side is up to
  const peerStatus = agentPeer ? agentStatus(agentPeer) : peer?.kind === 'user' ? personStatus(directory?.users.find((u) => u.id === peer.id)) : null;
  const placeholder = direct ? t('composer.placeholderDm', { name: title }) : t('composer.placeholderChannel', { channel: channel.name });
  const tabArchived = Boolean(currentTab?.archivedAt);
  const tabImport = currentTab?.import ?? null;
  // D82, D83: the agent controls around the composer, where agents answer (channels, a DM with an agent)
  const agentTools =
    !direct || agentPeer
      ? {
          channelId: channel.id,
          channelName: channel.name,
          composerKey: composerTargetKey({ channelId, conversationId }),
          direct,
          agentId: agentPeer?.id ?? null,
          canWrite: canWrite && isMember,
          archived: Boolean(channel.archivedAt),
          projectId: channel.projectId,
        }
      : null;
  const stop = runs.length ? { title: stopTitle(runs, lookup), onStop: stopRuns } : null;
  const canAttach = canWrite && isMember && !channel.archivedAt;
  const people = (channel.members ?? []).filter((m) => m.kind === 'user');
  const canDeleteTabs = direct && isMember && people.length === 1 && people[0]?.id === user.id;
  const tabsProps = {
    list: tabList,
    activeId: conversationId,
    canWrite: canWrite && !channel.archivedAt,
    creating: createTab.isPending,
    onSelect: (id: Id | null) => id !== conversationId && selectTab(id),
    onNew: () => createTab.mutate(),
    onRename: (c: ChatConversationSummary, t: string) => updateTab.mutate({ conversation: c, patch: { title: t } }),
    onClose: closeTab,
    onArchive: archiveTab,
    onReopen: reopenTab,
    // D88: only when I am the only person here (the others are agents); never in a conversation with other people
    ...(canDeleteTabs ? { onDelete: (c: ChatConversationSummary) => setDeletingTab(c) } : {}),
  };
  // D75: channels and group DMs have a Members button; a 1:1 DM has nobody to add (D14), its profile is the pill
  const hasMembersButton = !peer;
  const menuItems = headerMenuItems({
    phone,
    search: () => setSearching(true),
    ...(direct ? {} : { openDetails: () => setDetailsOpen(true) }),
    ...(hasMembersButton ? { members: () => setMembersOpen(true) } : {}),
    ...(agentPeer && isMember ? { handoff: () => setHandoff({ prompt: '', agentId: agentPeer.id }) } : {}),
    ...(channel.kind === 'group_dm' && isMember ? { leave: () => setLeavingDm(true) } : {}),
  });
  // files dropped anywhere on the conversation go to the composer
  const dropZone = canAttach
    ? {
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!dropping) setDropping(true);
        },
        onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false),
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e.dataTransfer)) return;
          e.preventDefault();
          setDropping(false);
          composerRef.current?.addFiles(filesFromDataTransfer(e.dataTransfer));
          composerRef.current?.focus();
        },
      }
    : {};

  // a brand-new conversation gets a warm, illustrated welcome instead of the plain header
  // same look as <EmptyState>, but its heading sits under the page <h1>, so it is an <h2>
  const welcome = (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <PlushArt src={welcomeArt(agentPeer)} className="mb-1" />
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-balance">
          {conversationId
            ? t('welcome.newTab', { name: title })
            : agentPeer
              ? t('welcome.agent', { name: agentPeer.name })
              : direct
                ? t('welcome.dm', { name: title })
                : t('welcome.channel', { name: channel.name })}
        </h2>
        <p className="mx-auto max-w-sm text-sm text-pretty text-muted">
          {conversationId
            ? agentPeer
              ? t('welcome.newTabAgent', { name: agentPeer.name })
              : t('welcome.newTabHint')
            : agentPeer
              ? t('welcome.agentHint', { role: agentPeer.role ? `${agentPeer.role.replace(/[.!?]?$/, '.')} ` : '' })
              : direct
                ? t('welcome.dmHint')
                : t('welcome.channelHint', { topic: channel.topic ? `${channel.topic.replace(/[.!?]?$/, '.')} ` : '' })}
        </p>
      </div>
    </div>
  );
  // D70: the start of the conversation, centred in the column: a big avatar (the agent's bee) or #, the name, one line
  const intro = (
    <div className="flex flex-col items-center px-6 pt-10 pb-6 text-center" data-testid="chat-intro">
      {peer || grouped ? (
        <ChannelIcon channel={channel} me={user.id} size="xl" />
      ) : (
        <span className="grid size-16 place-items-center rounded-2xl bg-hover">
          <ChannelIcon channel={channel} me={user.id} size="xl" />
        </span>
      )}
      <h2 className="mt-3 text-lg font-semibold text-balance">{currentTab ? conversationLabel(currentTab) : direct ? title : `#${channel.name}`}</h2>
      <p className="mt-1 max-w-md text-sm text-pretty text-muted">
        {currentTab
          ? t('intro.tab', { name: title, agent: agentPeer ? t('intro.tabAgent') : '' })
          : agentPeer
            ? t('intro.agent', { name: agentPeer.name, role: agentPeer.role ? ` (${agentPeer.role})` : '' })
            : direct
              ? t('intro.dm')
              : t('intro.channel', { name: channel.name, topic: channel.topic ? ` ${channel.topic.replace(/[.!?]?$/, '.')}` : '' })}
      </p>
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      {/* D70: the conversation sits on the content plane itself: no fill of its own, no header bar */}
      <section className="@container relative flex min-w-0 flex-1 flex-col" aria-label={title} {...dropZone}>
        {dropping && (
          <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-surface/85 text-center backdrop-blur-sm">
            <div>
              <p className="text-base font-semibold text-fg">{t('drop.title')}</p>
              <p className="text-sm text-muted">{direct ? t('drop.toDm', { name: title }) : t('drop.toChannel', { name: channel.name })}</p>
            </div>
          </div>
        )}
        {/*
          D70: a minimal header on the plane: the conversation in a centred pill (its avatar or #, the name,
          the status in small muted type; the pill opens the details, D61) and quiet 28 px icon buttons on
          the right. The two flexible sides keep the pill centred while there is room.
        */}
        <header className="flex h-12 shrink-0 items-center gap-2 px-2 sm:px-3 pointer-coarse:h-14" data-testid="chat-header">
          <div className="min-w-0 flex-1 basis-0 max-sm:hidden" aria-hidden />
          <div className="flex h-control-lg min-w-0 shrink items-center rounded-full transition-colors duration-150 has-[button:hover]:bg-hover">
            {grouped ? (
              <span className="flex shrink-0 items-center pl-1">
                <ChannelIcon channel={channel} me={user.id} size="xs" />
              </span>
            ) : peer ? (
              <ChatProfileLink target={peer} name={title} className="flex shrink-0 items-center rounded-full p-0.5 transition-[filter] hover:brightness-95 pointer-coarse:p-1.5">
                <ChannelIcon channel={channel} me={user.id} />
              </ChatProfileLink>
            ) : (
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-hover text-muted">
                <ChannelIcon channel={channel} me={user.id} size="xs" />
              </span>
            )}
            <button
              type="button"
              className="flex h-full min-w-0 items-center gap-2 rounded-full pr-2.5 pl-2 text-left"
              // a channel: its options (PLQ-464, D61); a 1:1 DM: the other side's profile; a group DM: its members (D75)
              onClick={(e) => (peer ? showChatProfile(peer, e.currentTarget) : direct ? setMembersOpen(true) : setDetailsOpen(true))}
              title={peer ? chatComponentMessages.t('profileOf', { name: title }) : direct ? t('members') : channel.topic ? `${t('channelDetails')}: ${channel.topic}` : t('channelDetails')}
              aria-haspopup="dialog"
            >
              <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
              {peerStatus ? (
                <span className="flex shrink-0 text-xs text-muted max-sm:hidden">
                  <StatusText status={peerStatus} until />
                </span>
              ) : (
                (channel.topic || agentPeer?.role) && <span className="max-w-60 min-w-0 truncate text-xs text-muted max-md:hidden">{channel.topic || agentPeer?.role}</span>
              )}
              {/* a 1:1 DM's name opens the profile, not a dialog of options */}
              {!peer && <ChevronDown className="size-3.5 shrink-0 text-subtle max-sm:hidden" aria-hidden />}
            </button>
          </div>
          <div className="flex flex-1 basis-0 items-center justify-end gap-0.5">
            {!direct && (
              <ModuleSlot
                name="channel.header"
                props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt), projectId: channel.projectId }}
              />
            )}
            {isMember && <NotificationMenu channel={channel} />}
            {/* D75: the members (a 1:1 DM has none to add: D14); phones: in the "…" menu instead, so the header fits */}
            {hasMembersButton && (
              <Button
                variant="ghost"
                size="md"
                className="gap-1 px-1.5 text-muted tabular-nums max-sm:hidden"
                aria-label={t('membersCount', { count: channel.memberCount })}
                title={t('members')}
                aria-haspopup="dialog"
                data-testid="chat-members"
                onClick={() => setMembersOpen(true)}
              >
                <Users className="size-4" aria-hidden />
                <span className="text-xs">{channel.memberCount}</span>
              </Button>
            )}
            {/* phones: in the "…" menu instead, so the header fits (headerMenuItems) */}
            <Button variant="ghost" size="icon" className="text-muted max-sm:hidden" aria-label={t('search')} title={t('search')} onClick={() => setSearching(true)}>
              <Search className="size-4" />
            </Button>
            {menuItems.length > 0 && (
              <Menu
                align="end"
                items={menuItems}
                trigger={(p) => (
                  <Button {...p} ref={p.ref as never} variant="ghost" size="icon" className="text-muted" aria-label={t('more')} title={t('more')}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                )}
              />
            )}
          </div>
        </header>
        {!direct && (
          <div className={cn(CHAT_COLUMN, 'flex px-4 md:px-5')}>
            <TtlCountdown channel={channel} canExtend={isMember && canWrite} className="mt-1" />
          </div>
        )}
        {tabsEnabled && (
          <>
            {/* desktop: browser-style tabs in the window's title bar; phones (no top bar): a strip above the messages */}
            <TopBarSlot name="center">
              <ConversationTabs variant="bar" peer={{ name: title, avatar: <ChannelIcon channel={channel} me={user.id} size="xs" /> }} {...tabsProps} />
            </TopBarSlot>
            <ConversationTabs className="md:hidden" {...tabsProps} />
          </>
        )}
        {agentPeer && isMember && !channel.archivedAt && (
          <div className={CHAT_COLUMN}>
            <ModuleSlot name="chat.dm.top" props={{ channelId: channel.id, agentId: agentPeer.id, focusComposer: () => composerRef.current?.focus() }} />
          </div>
        )}

        {messages.isLoading || (conversationId && tabsEnabled && !tabList) ? (
          <div className="grid flex-1 place-items-center">
            <FullPageSpinner />
          </div>
        ) : (
          <MessageList
            resetKey={`${channelId}:${tabKey}`}
            messages={flat}
            lookup={lookup}
            directory={directory}
            actions={actions}
            canWrite={canWrite}
            canModerate={canModerate}
            lastReadAt={lastReadAt}
            hasMore={messages.hasNextPage}
            loadingMore={messages.isFetchingNextPage}
            onLoadMore={() => void messages.fetchNextPage()}
            highlightId={search.thread ? null : (search.message ?? null)}
            header={flat.length === 0 && !messages.hasNextPage ? welcome : intro}
          />
        )}

        {/* phones: the bottom tab bar under it already clears the home indicator, so no second safe-area gap */}
        <div className="shrink-0 px-3 pb-3 md:px-5 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className={CHAT_COLUMN}>
            {channel.archivedAt ? (
              <ConversationStateBar
                icon={<Archive />}
                actions={
                  canManage &&
                  !channel.isDefault && (
                    <Button variant="outline" size="sm" icon={<ArchiveRestore className="size-4" />} loading={restore.isPending} onClick={() => restore.mutate()}>
                      {t('restoreChannel')}
                    </Button>
                  )
                }
              >
                {channel.archiveReason === 'ttl' && channel.ttlDays ? t('archived.ttl', { after: afterDaysLabel(channel.ttlDays) }) : t('archived.channel')}
              </ConversationStateBar>
            ) : tabArchived && currentTab ? (
              <ConversationStateBar
                icon={<Archive />}
                actions={
                  canWrite && (
                    <Button variant="outline" size="sm" icon={<ArchiveRestore className="size-4" />} loading={updateTab.isPending} onClick={() => reopenTab(currentTab)}>
                      {t('reopen')}
                    </Button>
                  )
                }
              >
                {t('archived.tab')}
              </ConversationStateBar>
            ) : tabImport && !tabImport.continuedAt && currentTab ? (
              <ImportedConversationBar meta={tabImport} mine={tabImport.importedBy === user.id} busy={continueImport.isPending} onContinue={() => continueImport.mutate(currentTab.id)} />
            ) : !isMember && channel.kind === 'public' ? (
              <ConversationStateBar
                icon={<Eye />}
                actions={
                  <Button variant="primary" size="sm" loading={join.isPending} onClick={() => join.mutate()}>
                    {t('join')}
                  </Button>
                }
              >
                {rich('browsing', { name: <span className="font-medium text-fg">#{channel.name}</span> })}
              </ConversationStateBar>
            ) : (
              <>
                {tabImport?.continuedAt && <ContinuedImportLine meta={tabImport} />}
                <TypingLine entries={typing} lookup={lookup} waiting={batching} />
                <Composer
                  ref={composerRef}
                  channelId={channelId}
                  conversationId={conversationId}
                  placeholder={placeholder}
                  disabled={!canWrite}
                  onSubmit={send}
                  autoFocus={!search.thread && isWide()}
                  commands={commands}
                  stop={stop}
                  // D82: "Plan", the autonomy level and the model sit in the composer bar where agents answer
                  // (channels, a DM with an agent); a DM between people keeps the plain field
                  tools={agentTools ? <ModuleSlot name="chat.composer.tools" props={agentTools} /> : undefined}
                  // D83: where the agents work, above the field (not for a continued Claude Code tab: it runs where it lives)
                  context={agentTools && !tabImport?.continuedAt ? <ModuleSlot name="chat.composer.context" props={agentTools} /> : undefined}
                />
              </>
            )}
          </div>
        </div>
      </section>

      {search.thread && (
        <ThreadPanel
          key={search.thread}
          channelId={channelId}
          rootId={search.thread}
          title={direct ? title : `#${channel.name}`}
          lookup={lookup}
          directory={directory}
          actions={actions}
          canWrite={canWrite && isMember}
          canModerate={canModerate}
          highlightId={search.message ?? null}
          onClose={closeThread}
          alsoSendLabel={channel.archivedAt ? null : direct ? t('alsoSendDm') : t('alsoSendChannel', { name: channel.name })}
          conversationId={conversationId}
        />
      )}

      {/* a channel's options (PLQ-464) as a dialog (D61) */}
      {!direct && (
        <Dialog open={detailsOpen} onClose={() => setDetailsOpen(false)} title={t('channelDetails')} size="md">
          <ChannelOptions channel={channel} canManage={canManage} />
        </Dialog>
      )}
      {/* D75: the members (channels, group DMs); a profile clicked in it stacks on top */}
      {hasMembersButton && <MembersDialog channel={channel} canManage={canManage} open={membersOpen} onClose={() => setMembersOpen(false)} />}
      {channel.kind === 'group_dm' && <LeaveConversationDialog channel={channel} open={leavingDm} onClose={() => setLeavingDm(false)} />}
      {/* the profile clicked in the conversation (PLQ-463) */}
      <ChatProfileDialog resetKey={channel.id} />

      {!direct && (
        <ModuleSlot
          name="channel.panel"
          props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt), projectId: channel.projectId }}
        />
      )}

      {handoff && (
        <HandoffDialog
          target={{ kind: 'chat', channelId: channel.id, threadId: null, conversationId, title: direct ? t('handoffTitle', { name: agentPeer?.name ?? title }) : `#${channel.name}` }}
          {...(handoff.agentId ? { agentId: handoff.agentId } : {})}
          prompt={handoff.prompt}
          needsPrompt
          onClose={() => setHandoff(null)}
        />
      )}
      <SearchDialog open={searching} onClose={() => setSearching(false)} channelId={channelId} {...(direct ? {} : { channelLabel: `#${channel.name}` })} />
      <CreateTaskDialog message={dialogs.taskFor} channel={channel} onClose={() => dialogs.setTaskFor(null)} />
      <SaveKnowledgeDialog message={dialogs.knowledgeFor} channel={channel} onClose={() => dialogs.setKnowledgeFor(null)} />
      <ConfirmDialog
        open={dialogs.deleteFor !== null}
        onClose={() => dialogs.setDeleteFor(null)}
        onConfirm={() => void dialogs.confirmDelete()}
        loading={dialogs.deleting}
        danger
        title={t('deleteTitle')}
        description={t('deleteHint')}
        confirmLabel={t('delete')}
      />
      <ConfirmDialog
        open={deletingTab !== null}
        onClose={() => !deleteTab.isPending && setDeletingTab(null)}
        onConfirm={() => deletingTab && deleteTab.mutate(deletingTab)}
        loading={deleteTab.isPending}
        danger
        title={t('deleteTab.title', { name: conversationLabel(deletingTab ?? deleteTab.variables ?? { title: '' }) })}
        description={t('deleteTab.description')}
        confirmLabel={t('deleteTab.confirm')}
      />
    </div>
  );
}
