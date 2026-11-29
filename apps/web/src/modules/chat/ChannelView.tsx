import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Check, Forward, Hash, Info, Lock, MessageCircle, MoreHorizontal, Palette, Search, Server, Users } from 'lucide-react';
import { AGENT_REPLY_STYLE_LABELS, AGENT_REPLY_STYLES, agentReplyStyleOf, type AgentReplyStyle, type ChatConversationSummary, type Id } from '@hive/contracts';
import { HandoffDialog, ModuleSlot, platform, TopBarSlot, useRightPanel, useServerCapability, useSession, useTyping, useWsTopic, detectMac, isModalOpen, matchesShortcut } from '@/shell';
import { Avatar, Button, ConfirmDialog, EmptyState, FullPageSpinner, ILLUSTRATIONS, Menu, PlushArt, StatusText, agentStatus, personStatus, resolveAgentAvatar, toast, type MenuItem } from '@/ui';
import { ApiError } from '@/shell';
import { chatApi, chatKeys } from './api';
import { patchChannel } from './cache';
import { filesFromDataTransfer, hasFiles } from './attachments/files';
import { Composer, type ComposerHandle } from './components/Composer';
import { CLOSE_TAB_KEYS, ConversationTabs, NEW_TAB_KEYS, openTabs } from './components/ConversationTabs';
import { conversationLabel, tabAfterClose, tabAt, tabUnread } from './conversations';
import { MessageList } from './components/MessageList';
import { ContinuedImportLine, ImportedConversationBar } from './components/ImportedConversationBar';
import { NotificationMenu } from './components/NotificationMenu';
import { TtlCountdown } from './components/TtlCountdown';
import { ThreadPanel } from './components/ThreadPanel';
import { ChatProfileLink } from './components/ProfileLink';
import { ChatRightPanel } from './components/ChatRightPanel';
import { TypingLine } from './components/TypingLine';
import { ChannelSettingsDialog } from './dialogs/ChannelSettingsDialog';
import { ChannelOptions } from './panel/ChannelOptions';
import { ChatAppearanceDialog } from './appearance/ChatAppearanceDialog';
import { CreateTaskDialog } from './dialogs/CreateTaskDialog';
import { SaveKnowledgeDialog } from './dialogs/SaveKnowledgeDialog';
import { SearchDialog } from './dialogs/SearchDialog';
import { channelTitle, dmPeer, isDirect } from './format';
import { useChannelDetails, useChannels, useChannelSummary, useConversations, useDirectory, useLookup, useMessages } from './hooks';
import { activeChannel, activeConversation, lastChannel, lastTab, rememberChannel, rememberTab, useAgentBatching } from './store';
import { afterDaysLabel } from './ttl';
import type { ChannelSummary, ChatMessage, ConversationList } from './types';
import { useChatActions, usePostMessage, useSendMessage } from './useChatActions';
import { stoppableRuns, stopTitle, useComposerCommands } from './composer-commands';

/** /chat — open the last visited (or default) conversation. */
export function ChatIndexPage() {
  const { org } = useSession();
  const { data, isLoading, isError } = useChannels();
  if (isLoading) return <FullPageSpinner />;
  if (isError || !data) return <EmptyState className="h-full" icon={<MessageCircle />} title="Nie udało się wczytać czatu" description="Sprawdź połączenie z serwerem." />;
  const last = lastChannel(org.id);
  const target = data.find((c) => c.id === last) ?? data.find((c) => c.isDefault) ?? data[0];
  if (!target) return <EmptyState className="h-full" icon={<MessageCircle />} title="Brak rozmów" description="Utwórz kanał albo napisz do kogoś." />;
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

function ChannelIcon({ channel, me, size = 'sm' }: { channel: ChannelSummary; me: Id; size?: 'xs' | 'sm' }) {
  const { data } = useDirectory();
  const icon = size === 'xs' ? 'size-4 text-current' : 'size-5 text-muted';
  if (channel.kind === 'public') return <Hash className={icon} />;
  if (channel.kind === 'private') return <Lock className={icon} />;
  const peer = dmPeer(channel, me);
  if (!peer) return <Users className={icon} />;
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? 'Agent'} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size={size} />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size={size} />;
}

function ChannelView({ channelId }: { channelId: Id }) {
  const { org, user, hasRole, settings: userSettings, updateSettings } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ChatSearch;
  const details = useChannelDetails(channelId);
  const listed = useChannelSummary(channelId);
  const channel = listed ?? details.data?.channel;
  const directory = useDirectory().data;
  const lookup = useLookup();
  // PLQ-407: tabs of a private conversation (`?c=`; none = the main tab „Główna”)
  const conversationId = search.c ?? null;
  // PLQ-421: a server without `dm-tabs` has no conversations endpoint — no tab bar (the update banner says why)
  const dmTabs = useServerCapability('dm-tabs') !== false;
  const tabsEnabled = Boolean(dmTabs && channel && isDirect(channel) && channel.isMember);
  const tabs = useConversations(channelId, tabsEnabled);
  const tabList = tabs.data;
  const currentTab = conversationId ? tabList?.conversations.find((c) => c.id === conversationId) : undefined;
  const messages = useMessages(channelId, conversationId);
  const typing = useTyping(channelId);
  const batching = useAgentBatching(channelId, null, conversationId);
  const send = useSendMessage(channelId, null, { conversationId });
  // DMs: the details dialog (channels: the options in the right sidebar, PLQ-464)
  const [settings, setSettings] = useState<null | 'about' | 'runner'>(null);
  const rightPanel = useRightPanel();
  const [handoff, setHandoff] = useState<{ prompt: string; agentId: Id | null } | null>(null);
  const post = usePostMessage(channelId, null, { conversationId });
  const [searching, setSearching] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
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

  // mark read while visible — in a DM only the tab on screen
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

  // ---- tabs (PLQ-407) -----------------------------------------------------------------------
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
    onError: (err) => toast.error('Nie udało się otworzyć nowej rozmowy', { description: (err as Error).message }),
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
    onError: (err) => toast.error('Nie udało się zmienić rozmowy', { description: (err as Error).message }),
  });
  // PLQ-436: „Kontynuuj w Hive5” on a tab imported from Claude Code
  const continueImport = useMutation({
    mutationFn: (id: Id) => chatApi.continueImport(id),
    onSuccess: (c) => {
      qc.setQueryData<ConversationList>(chatKeys.conversations(channelId), (d) => (d ? { ...d, conversations: d.conversations.map((x) => (x.id === c.id ? c : x)) } : d));
      refreshTabs();
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    onError: (err) => toast.error('Nie udało się kontynuować rozmowy', { description: (err as Error).message }),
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
        onSuccess: () =>
          toast.success(`Zarchiwizowano „${conversationLabel(c)}”`, { description: 'Znajdziesz ją w menu kart, w sekcji Archiwalne.', action: { label: 'Cofnij', onClick: () => reopenTab(c) } }),
      },
    );
  };
  const reopenTab = (c: ChatConversationSummary) => {
    updateTab.mutate({ conversation: c, patch: { archived: false, hidden: false } });
    selectTab(c.id);
  };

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
  // agents of a channel (their skills in the „/” menu); DMs carry their members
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
      toast.success(`Przywrócono #${c.name}`);
    },
    onError: (err) => toast.error('Nie udało się przywrócić kanału', { description: (err as Error).message }),
  });

  const join = useMutation({
    mutationFn: () => chatApi.join(channelId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) });
    },
    onError: (err) => toast.error('Nie udało się dołączyć', { description: (err as Error).message }),
  });

  const flat = useMemo(() => [...(messages.data?.pages ?? [])].reverse().flatMap((p) => p.messages), [messages.data]);
  const peerAgent = channel ? dmPeer(channel, user.id) : null;
  // U1: agents working on a turn I started (or any, for moderators) — Send becomes „Zatrzymaj”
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
        title={notFound ? 'Nie znaleziono rozmowy' : 'Nie udało się wczytać rozmowy'}
        description={notFound ? 'Kanał nie istnieje albo nie masz do niego dostępu.' : (details.error as Error).message}
        action={<Button onClick={() => void navigate({ to: '/chat' })}>Wróć do czatu</Button>}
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
  const agentPeer = peer?.kind === 'agent' ? directory?.agents.find((a) => a.id === peer.id) : undefined;
  // F11: the DM header says what the other side is up to
  const peerStatus = agentPeer ? agentStatus(agentPeer) : peer?.kind === 'user' ? personStatus(directory?.users.find((u) => u.id === peer.id)) : null;
  // F10: „Prosto / Technicznie” — the person's own setting (Ustawienia → profil), for every agent
  const replyStyle = agentReplyStyleOf(userSettings);
  const setReplyStyle = (s: AgentReplyStyle | null) =>
    void updateSettings({ agentReplyStyle: s } as Record<string, unknown>).then(
      () => toast.success(s ? `Agenci odpowiedzą Ci: ${AGENT_REPLY_STYLE_LABELS[s].toLowerCase()}` : 'Agenci odpowiedzą Ci swoim stylem'),
      (err: unknown) => toast.error('Nie udało się zapisać stylu odpowiedzi', { description: err instanceof Error ? err.message : String(err) }),
    );
  const styleIcon = (on: boolean) => (on ? <Check /> : <span className="block size-4" aria-hidden />);
  const replyStyleItems: MenuItem[] = [
    { type: 'separator' },
    { type: 'label', label: 'Jak agenci mają Ci odpowiadać' },
    { label: 'Jak agent uzna', icon: styleIcon(replyStyle === null), onSelect: () => setReplyStyle(null) },
    ...AGENT_REPLY_STYLES.map((s): MenuItem => ({ label: AGENT_REPLY_STYLE_LABELS[s], icon: styleIcon(replyStyle === s), onSelect: () => setReplyStyle(s) })),
  ];
  const placeholder = direct ? `Napisz do ${title}` : `Napisz na #${channel.name}`;
  const tabArchived = Boolean(currentTab?.archivedAt);
  const tabImport = currentTab?.import ?? null;
  const stop = runs.length ? { title: stopTitle(runs, lookup), onStop: stopRuns } : null;
  const canAttach = canWrite && isMember && !channel.archivedAt;
  // where the agents of this conversation run — lives in the details dialog, not the header
  const showRunner = isMember && !channel.archivedAt && (!direct || Boolean(agentPeer));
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
  };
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
  const agentArt = agentPeer ? resolveAgentAvatar(agentPeer.avatar, agentPeer.slug).image : null;
  // same look as <EmptyState>, but its heading sits under the page <h1>, so it is an <h2>
  const welcome = (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <PlushArt src={agentArt?.startsWith('/mascots/') ? agentArt : ILLUSTRATIONS.bee} className="mb-1" />
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-balance">
          {conversationId ? `Nowa rozmowa z ${title}` : agentPeer ? `Cześć, tu ${agentPeer.name}!` : direct ? `To początek rozmowy z ${title}` : `Cisza w #${channel.name}`}
        </h2>
        <p className="mx-auto max-w-sm text-sm text-pretty text-muted">
          {conversationId
            ? agentPeer
              ? `Osobny wątek: ${agentPeer.name} zaczyna tu od zera i nie widzi innych kart. Pamięć agenta zostaje wspólna.`
              : 'Osobny wątek tej rozmowy — wiadomości z innych kart tu nie trafiają.'
            : agentPeer
              ? `${agentPeer.role ? `${agentPeer.role.replace(/[.!?]?$/, '.')} ` : ''}Napisz, czego potrzebujesz — odpowiem na każdą wiadomość.`
              : direct
                ? 'Przywitaj się — dobra współpraca zaczyna się od „cześć”.'
                : `${channel.topic ? `${channel.topic.replace(/[.!?]?$/, '.')} ` : ''}Napisz pierwszą wiadomość albo zawołaj @agenta — chętnie pomoże.`}
        </p>
      </div>
    </div>
  );
  const intro = (
    <div className="px-5 pt-8 pb-4">
      <div className="mb-3 grid size-12 place-items-center rounded-xl bg-surface-2">
        <ChannelIcon channel={channel} me={user.id} />
      </div>
      <h2 className="text-xl font-bold">{currentTab ? conversationLabel(currentTab) : direct ? title : `#${channel.name}`}</h2>
      <p className="mt-1 text-sm text-muted">
        {currentTab
          ? `Osobna rozmowa z ${title}${agentPeer ? ' — z własnym kontekstem agenta' : ''}. Pozostałe karty znajdziesz na pasku kart u góry.`
          : agentPeer
            ? `To początek rozmowy z agentem ${agentPeer.name}${agentPeer.role ? ` (${agentPeer.role})` : ''}. Agent odpowie na każdą Twoją wiadomość.`
            : direct
              ? `To początek Waszej rozmowy.`
              : `To początek kanału #${channel.name}.${channel.topic ? ` ${channel.topic.replace(/[.!?]?$/, '.')}` : ''} Wspomnij @agenta, aby poprosić go o pomoc.`}
      </p>
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      <section className="@container relative flex min-w-0 flex-1 flex-col bg-surface" aria-label={title} {...dropZone}>
        {dropping && (
          <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-surface/85 text-center backdrop-blur-sm">
            <div>
              <p className="text-base font-semibold text-fg">Upuść pliki</p>
              <p className="text-sm text-muted">Zostaną dołączone do wiadomości {direct ? `do ${title}` : `na #${channel.name}`}</p>
            </div>
          </div>
        )}
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4 md:px-5">
          {peer ? (
            <ChatProfileLink target={peer} name={title} className="flex shrink-0 items-center rounded-full transition-[filter] hover:brightness-95">
              <ChannelIcon channel={channel} me={user.id} />
            </ChatProfileLink>
          ) : (
            <span className="flex shrink-0 items-center">
              <ChannelIcon channel={channel} me={user.id} />
            </span>
          )}
          <button
            type="button"
            className="min-w-24 flex-1 text-left"
            // channels: opens the right sidebar with the channel's options (PLQ-464)
            onClick={() => (direct ? setSettings('about') : rightPanel.setOpen(true))}
            {...(direct ? {} : { title: 'Szczegóły kanału', 'aria-controls': 'right-sidebar' })}
          >
            <h1 className="truncate text-[15px] font-semibold">{title}</h1>
            {peerStatus ? (
              <p className="flex text-xs text-muted">
                <StatusText status={peerStatus} until />
              </p>
            ) : (
              (channel.topic || agentPeer) && <p className="truncate text-xs text-muted">{channel.topic || agentPeer?.role}</p>
            )}
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {!direct && <ModuleSlot name="channel.header" props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt) }} />}
            {isMember && <NotificationMenu channel={channel} />}
            <Button variant="ghost" size="icon-sm" aria-label="Szukaj w wiadomościach" title="Szukaj w wiadomościach" onClick={() => setSearching(true)}>
              <Search className="size-4" />
            </Button>
            {/* channels: everything else lives in the right sidebar (PLQ-464); DMs keep the menu until PLQ-465 */}
            {direct && (
              <Menu
                align="end"
                items={[
                  { label: 'Szczegóły rozmowy', icon: <Info />, onSelect: () => setSettings('about') },
                  ...(showRunner ? [{ label: 'Gdzie pracują agenci…', icon: <Server />, onSelect: () => setSettings('runner') } satisfies MenuItem] : []),
                  ...(agentPeer && isMember ? [{ label: 'Zleć wykonanie…', icon: <Forward />, onSelect: () => setHandoff({ prompt: '', agentId: agentPeer.id }) } satisfies MenuItem] : []),
                  { label: 'Wygląd rozmowy…', icon: <Palette />, onSelect: () => setAppearanceOpen(true) },
                  ...(agentPeer ? replyStyleItems : []),
                ]}
                trigger={(p) => (
                  <Button {...p} variant="ghost" size="icon-sm" aria-label="Więcej opcji rozmowy" title="Więcej">
                    <MoreHorizontal className="size-4" />
                  </Button>
                )}
              />
            )}
          </div>
        </header>
        {!direct && <TtlCountdown channel={channel} canExtend={isMember && canWrite} className="mx-4 mt-2 self-start" />}
        {tabsEnabled && (
          <>
            {/* desktop: browser-style tabs in the window's title bar; phones (no top bar): a strip above the messages */}
            <TopBarSlot name="center">
              <ConversationTabs variant="bar" peer={{ name: title, avatar: <ChannelIcon channel={channel} me={user.id} size="xs" /> }} {...tabsProps} />
            </TopBarSlot>
            <ConversationTabs className="md:hidden" {...tabsProps} />
          </>
        )}
        {agentPeer && isMember && !channel.archivedAt && <ModuleSlot name="chat.dm.top" props={{ channelId: channel.id, agentId: agentPeer.id, focusComposer: () => composerRef.current?.focus() }} />}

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

        <div className="shrink-0 px-3 pb-3 md:px-5" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          {channel.archivedAt ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-center text-sm text-muted sm:flex-row">
              <span className="flex items-center gap-2">
                <Archive className="size-4 shrink-0" />
                {channel.archiveReason === 'ttl' && channel.ttlDays
                  ? `Kanał został automatycznie zarchiwizowany ${afterDaysLabel(channel.ttlDays)} bez aktywności — można go tylko czytać.`
                  : 'Kanał jest zarchiwizowany — można go tylko czytać.'}
              </span>
              {canManage && !channel.isDefault && (
                <Button variant="outline" size="sm" loading={restore.isPending} onClick={() => restore.mutate()}>
                  Przywróć kanał
                </Button>
              )}
            </div>
          ) : tabArchived && currentTab ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-center text-sm text-muted sm:flex-row">
              <span className="flex items-center gap-2">
                <Archive className="size-4 shrink-0" />
                Ta rozmowa jest zarchiwizowana — można ją tylko czytać.
              </span>
              {canWrite && (
                <Button variant="outline" size="sm" loading={updateTab.isPending} onClick={() => reopenTab(currentTab)}>
                  <ArchiveRestore className="size-4" />
                  Otwórz ponownie
                </Button>
              )}
            </div>
          ) : tabImport && !tabImport.continuedAt && currentTab ? (
            <ImportedConversationBar meta={tabImport} mine={tabImport.importedBy === user.id} busy={continueImport.isPending} onContinue={() => continueImport.mutate(currentTab.id)} />
          ) : !isMember && channel.kind === 'public' ? (
            <div className="flex flex-col items-center justify-between gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm sm:flex-row">
              <span className="text-muted">
                Przeglądasz <span className="font-medium text-fg">#{channel.name}</span>
              </span>
              <Button variant="primary" size="sm" loading={join.isPending} onClick={() => join.mutate()}>
                Dołącz do kanału
              </Button>
            </div>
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
              />
            </>
          )}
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
          alsoSendLabel={channel.archivedAt ? null : direct ? 'Wyślij też do rozmowy' : `Wyślij też na #${channel.name}`}
          conversationId={conversationId}
        />
      )}

      {/* the right sidebar: the profile clicked in the conversation (PLQ-463) on top of the channel's options (PLQ-464) */}
      <ChatRightPanel
        channelId={channel.id}
        options={direct ? null : { title: 'Szczegóły kanału', content: <ChannelOptions channel={channel} canManage={canManage} showRunner={showRunner} canWrite={canWrite && isMember} /> }}
      />

      {!direct && <ModuleSlot name="channel.panel" props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt) }} />}

      {direct && <ChannelSettingsDialog open={settings !== null} onClose={() => setSettings(null)} channel={channel} canManage={canManage} showRunner={showRunner} initialTab={settings ?? 'about'} />}
      {handoff && (
        <HandoffDialog
          target={{ kind: 'chat', channelId: channel.id, threadId: null, conversationId, title: direct ? `Rozmowa z ${agentPeer?.name ?? title}` : `#${channel.name}` }}
          {...(handoff.agentId ? { agentId: handoff.agentId } : {})}
          prompt={handoff.prompt}
          needsPrompt
          onClose={() => setHandoff(null)}
        />
      )}
      <ChatAppearanceDialog open={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
      <SearchDialog open={searching} onClose={() => setSearching(false)} channelId={channelId} channelLabel={direct ? 'tej rozmowie' : `#${channel.name}`} />
      <CreateTaskDialog message={dialogs.taskFor} channel={channel} onClose={() => dialogs.setTaskFor(null)} />
      <SaveKnowledgeDialog message={dialogs.knowledgeFor} channel={channel} onClose={() => dialogs.setKnowledgeFor(null)} />
      <ConfirmDialog
        open={dialogs.deleteFor !== null}
        onClose={() => dialogs.setDeleteFor(null)}
        onConfirm={() => void dialogs.confirmDelete()}
        loading={dialogs.deleting}
        danger
        title="Usunąć wiadomość?"
        description="Tej operacji nie można cofnąć."
        confirmLabel="Usuń"
      />
    </div>
  );
}
