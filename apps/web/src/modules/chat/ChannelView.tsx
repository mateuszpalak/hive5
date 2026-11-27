import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, Forward, Hash, Info, Lock, MessageCircle, MoreHorizontal, Search, Server, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { HandoffDialog, ModuleSlot, platform, ProfileTrigger, useSession, useTyping, useWsTopic } from '@/shell';
import { Avatar, Button, ConfirmDialog, EmptyState, FullPageSpinner, ILLUSTRATIONS, Menu, PlushArt, resolveAgentAvatar, toast, type MenuItem } from '@/ui';
import { ApiError } from '@/shell';
import { chatApi, chatKeys } from './api';
import { patchChannel } from './cache';
import { filesFromDataTransfer, hasFiles } from './attachments/files';
import { Composer, type ComposerHandle } from './components/Composer';
import { MessageList } from './components/MessageList';
import { NotificationMenu } from './components/NotificationMenu';
import { TtlCountdown } from './components/TtlCountdown';
import { ThreadPanel } from './components/ThreadPanel';
import { TypingLine } from './components/TypingLine';
import { ChannelSettingsDialog } from './dialogs/ChannelSettingsDialog';
import { CreateTaskDialog } from './dialogs/CreateTaskDialog';
import { SaveKnowledgeDialog } from './dialogs/SaveKnowledgeDialog';
import { SearchDialog } from './dialogs/SearchDialog';
import { channelTitle, dmPeer, isDirect } from './format';
import { useChannelDetails, useChannels, useChannelSummary, useDirectory, useLookup, useMessages } from './hooks';
import { activeChannel, lastChannel, rememberChannel } from './store';
import { afterDaysLabel } from './ttl';
import type { ChannelSummary, ChatMessage } from './types';
import { useChatActions, useSendMessage } from './useChatActions';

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

type ChatSearch = { thread?: string; message?: string };

/** don't pop the on-screen keyboard on phones when a conversation opens */
const isWide = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 768px)').matches;

export function ChannelPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  return <ChannelView key={channelId} channelId={channelId} />;
}

function ChannelIcon({ channel, me }: { channel: ChannelSummary; me: Id }) {
  const { data } = useDirectory();
  if (channel.kind === 'public') return <Hash className="size-5 text-muted" />;
  if (channel.kind === 'private') return <Lock className="size-5 text-muted" />;
  const peer = dmPeer(channel, me);
  if (!peer) return <Users className="size-5 text-muted" />;
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? 'Agent'} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="sm" />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size="sm" />;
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
  const messages = useMessages(channelId);
  const typing = useTyping(channelId);
  const send = useSendMessage(channelId);
  const [settings, setSettings] = useState<null | 'about' | 'members' | 'runner'>(null);
  const [handoff, setHandoff] = useState(false);
  const [searching, setSearching] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);
  const [dropping, setDropping] = useState(false);

  const isMember = channel?.isMember ?? false;
  // read position when the conversation was opened (before we mark it read)
  const openedLastRead = useRef<string | null | undefined>(undefined);
  if (openedLastRead.current === undefined && channel) openedLastRead.current = channel.lastReadAt;
  useWsTopic(channel && !isMember ? `channel:${channelId}` : null);

  // active channel + remember it
  useEffect(() => {
    activeChannel.set(channelId);
    rememberChannel(org.id, channelId);
    return () => {
      if (activeChannel.get() === channelId) activeChannel.set(null);
    };
  }, [channelId, org.id]);

  // mark read while visible
  const unread = (channel?.unread ?? 0) + (channel?.mentions ?? 0);
  const markRead = useCallback(() => {
    if (!isMember || !platform.isForeground()) return;
    patchChannel(qc, org.id, channelId, (c) => ({ ...c, unread: 0, mentions: 0 }));
    void chatApi.markRead(channelId).catch(() => {});
  }, [qc, org.id, channelId, isMember]);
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
    (m: ChatMessage) => void navigate({ to: '/chat/$channelId', params: { channelId }, search: { thread: m.threadId ?? m.id } } as never),
    [navigate, channelId],
  );
  const closeThread = () => void navigate({ to: '/chat/$channelId', params: { channelId }, search: {} } as never);
  const { actions, dialogs } = useChatActions({ onReply: openThread });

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

  if (details.isError && !listed) {
    const notFound = details.error instanceof ApiError && (details.error.status === 404 || details.error.status === 403);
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
  const placeholder = direct ? `Napisz do ${title}` : `Napisz na #${channel.name}`;
  const canAttach = canWrite && isMember && !channel.archivedAt;
  // where the agents of this conversation run — lives in the details dialog, not the header
  const showRunner = isMember && !channel.archivedAt && (!direct || Boolean(agentPeer));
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
        <h2 className="text-base font-semibold text-balance">{agentPeer ? `Cześć, tu ${agentPeer.name}!` : direct ? `To początek rozmowy z ${title}` : `Cisza w #${channel.name}`}</h2>
        <p className="mx-auto max-w-sm text-sm text-pretty text-muted">
          {agentPeer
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
      <h2 className="text-xl font-bold">{direct ? title : `#${channel.name}`}</h2>
      <p className="mt-1 text-sm text-muted">
        {agentPeer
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
            <ProfileTrigger target={peer} name={title} className="flex shrink-0 items-center rounded-full transition-[filter] hover:brightness-95">
              <ChannelIcon channel={channel} me={user.id} />
            </ProfileTrigger>
          ) : (
            <span className="flex shrink-0 items-center">
              <ChannelIcon channel={channel} me={user.id} />
            </span>
          )}
          <button type="button" className="min-w-24 flex-1 text-left" onClick={() => setSettings('about')}>
            <h1 className="truncate text-[15px] font-semibold">{title}</h1>
            {(channel.topic || agentPeer) && <p className="truncate text-xs text-muted">{channel.topic || agentPeer?.role}</p>}
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {!direct && <ModuleSlot name="channel.header" props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt) }} />}
            {isMember && <NotificationMenu channel={channel} />}
            <Button variant="ghost" size="icon-sm" aria-label="Szukaj w wiadomościach" title="Szukaj w wiadomościach" onClick={() => setSearching(true)}>
              <Search className="size-4" />
            </Button>
            <Menu
              align="end"
              items={[
                { label: direct ? 'Szczegóły rozmowy' : 'Szczegóły kanału', icon: <Info />, onSelect: () => setSettings('about') },
                ...(!direct ? [{ label: 'Członkowie', icon: <Users />, hint: channel.memberCount, onSelect: () => setSettings('members') } satisfies MenuItem] : []),
                ...(showRunner ? [{ label: 'Gdzie pracują agenci…', icon: <Server />, onSelect: () => setSettings('runner') } satisfies MenuItem] : []),
                ...(agentPeer && isMember ? [{ label: 'Zleć wykonanie…', icon: <Forward />, onSelect: () => setHandoff(true) } satisfies MenuItem] : []),
              ]}
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon-sm" aria-label="Więcej opcji rozmowy" title="Więcej">
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
            />
          </div>
        </header>
        {!direct && <TtlCountdown channel={channel} canExtend={isMember && canWrite} className="mx-4 mt-2 self-start" />}

        {messages.isLoading ? (
          <div className="grid flex-1 place-items-center">
            <FullPageSpinner />
          </div>
        ) : (
          <MessageList
            resetKey={channelId}
            messages={flat}
            lookup={lookup}
            directory={directory}
            actions={actions}
            canWrite={canWrite}
            canModerate={canModerate}
            lastReadAt={openedLastRead.current ?? null}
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
              <TypingLine entries={typing} lookup={lookup} />
              <Composer ref={composerRef} channelId={channelId} placeholder={placeholder} disabled={!canWrite} onSubmit={send} autoFocus={!search.thread && isWide()} />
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
        />
      )}

      {!direct && <ModuleSlot name="channel.panel" props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt) }} />}

      <ChannelSettingsDialog open={settings !== null} onClose={() => setSettings(null)} channel={channel} canManage={canManage} showRunner={showRunner} initialTab={settings ?? 'about'} />
      {handoff && agentPeer && <HandoffDialog target={{ kind: 'chat', channelId: channel.id, threadId: null, title: `Rozmowa z ${agentPeer.name}` }} agentId={agentPeer.id} needsPrompt onClose={() => setHandoff(false)} />}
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
