import { useCallback, useMemo, useRef } from 'react';
import { Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { MessageCircle } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { ApiError, ModuleSlot, useCompactChrome, useServerCapability, useSession } from '@/shell';
import { Button, cn, EmptyState, FullPageSpinner } from '@/ui';
import type { ComposerHandle } from './components/Composer';
import { MessageList } from './components/MessageList';
import { ThreadPanel } from './components/ThreadPanel';
import { TtlCountdown } from './components/TtlCountdown';
import { isDirect } from './format';
import { useChannelDetails, useChannels, useChannelSummary, useConversations, useDirectory, useLookup, useMessages } from './hooks';
import { lastChannel } from './store';
import type { ChatMessage } from './types';
import { useChatActions, usePostMessage, useSendMessage } from './useChatActions';
import { chatViewMessages } from './view.messages';
import { CHAT_COLUMN } from './appearance/appearance';
import { ChannelDialogs } from './channel/ChannelDialogs';
import { ChannelFooter } from './channel/ChannelFooter';
import { ChannelHeader } from './channel/ChannelHeader';
import { ChannelIntro, ChannelWelcome } from './channel/ChannelIntro';
import { ChannelTabs } from './channel/ChannelTabs';
import { channelViewModel } from './channel/channel-view-model';
import { useChannelActivity } from './channel/use-channel-activity';
import { useChannelCommands } from './channel/use-channel-commands';
import { useChannelDialogs, useChannelMembership, useDropZone } from './channel/use-channel-ui';
import { useConversationTabs, type ChatSearch } from './channel/use-conversation-tabs';
import { useTabShortcuts } from './channel/use-tab-shortcuts';
import { errorMessage } from '@hive/contracts';

const { t } = chatViewMessages;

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

export function ChannelPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  return <ChannelView key={channelId} channelId={channelId} />;
}

function useThreadNavigation(channelId: Id, conversationId: Id | null) {
  const navigate = useNavigate();
  const openThread = useCallback(
    (m: ChatMessage) => void navigate({ to: '/chat/$channelId', params: { channelId }, search: { thread: m.threadId ?? m.id, ...(m.conversationId ? { c: m.conversationId } : {}) } } as never),
    [navigate, channelId],
  );
  const closeThread = () => void navigate({ to: '/chat/$channelId', params: { channelId }, search: conversationId ? { c: conversationId } : {} } as never);
  return { openThread, closeThread };
}

function ChannelView({ channelId }: { channelId: Id }) {
  const { org, user, hasRole } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ChatSearch;
  const details = useChannelDetails(channelId);
  const listed = useChannelSummary(channelId);
  const channel = listed ?? details.data?.channel;
  const directory = useDirectory().data;
  const lookup = useLookup();
  const compact = useCompactChrome();
  const conversationId = compact ? null : (search.c ?? null);
  const dmTabs = useServerCapability('dm-tabs') !== false;
  const tabsEnabled = Boolean(!compact && dmTabs && channel && isDirect(channel) && channel.isMember);
  const tabList = useConversations(channelId, tabsEnabled).data;
  const currentTab = conversationId ? tabList?.conversations.find((c) => c.id === conversationId) : undefined;
  const messages = useMessages(channelId, conversationId);
  const send = useSendMessage(channelId, null, { conversationId });
  const post = usePostMessage(channelId, null, { conversationId });
  const dialogs = useChannelDialogs(channelId);
  const composerRef = useRef<ComposerHandle>(null);
  const lastReadAt = useChannelActivity({ orgId: org.id, channelId, conversationId, channel, tabList, tabsEnabled });
  const { openThread, closeThread } = useThreadNavigation(channelId, conversationId);
  const tabs = useConversationTabs({ channelId, conversationId, tabList, tabsEnabled, search, composerRef });
  useTabShortcuts(tabsEnabled, {
    openIds: tabs.openIds,
    conversationId,
    currentTab,
    canCreate: tabsEnabled && !channel?.archivedAt && !tabs.createTab.isPending,
    create: () => tabs.createTab.mutate(),
    close: tabs.closeTab,
    select: tabs.selectTab,
  });
  const { actions, dialogs: chatDialogs } = useChatActions({ onReply: openThread });
  const membership = useChannelMembership(org.id, channelId);
  const flat = useMemo(() => [...(messages.data?.pages ?? [])].reverse().flatMap((p) => p.messages), [messages.data]);
  const vm = channel ? channelViewModel({ channel, me: user.id, details: details.data, directory, lookup, isAdmin: hasRole('admin') }) : null;
  const { commands, stop } = useChannelCommands({
    channelId,
    channel,
    me: user.id,
    moderator: hasRole('admin') || (details.data?.canManage ?? false),
    writable: details.data?.canWrite ?? Boolean(channel?.isMember && !channel.archivedAt),
    messages: flat,
    directory,
    lookup,
    post,
    actions,
    openTask: chatDialogs.setTaskFor,
    openHandoff: dialogs.setHandoff,
  });
  const drop = useDropZone(Boolean(vm && vm.canWrite && vm.isMember && !vm.channel.archivedAt), composerRef);

  if (details.isError && !listed) {
    const notFound = details.error instanceof ApiError && (details.error.code === 'not_found' || details.error.code === 'forbidden');
    return (
      <EmptyState
        className="h-full"
        icon={<MessageCircle />}
        title={notFound ? t('notFound') : t('conversationLoadFailed')}
        description={notFound ? t('notFoundHint') : errorMessage(details.error)}
        action={<Button onClick={() => void navigate({ to: '/chat' })}>{t('backToChat')}</Button>}
      />
    );
  }
  if (!vm) return <FullPageSpinner />;
  const { direct, title, canWrite, canModerate, isMember, agentPeer } = vm;
  const ch = vm.channel;

  return (
    <div className="flex h-full min-h-0">
      <section className="@container relative flex min-w-0 flex-1 flex-col" aria-label={title} {...drop.zone}>
        {drop.dropping && (
          <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-surface/85 text-center backdrop-blur-sm">
            <div>
              <p className="text-base font-semibold text-fg">{t('drop.title')}</p>
              <p className="text-sm text-muted">{direct ? t('drop.toDm', { name: title }) : t('drop.toChannel', { name: ch.name })}</p>
            </div>
          </div>
        )}
        <ChannelHeader vm={vm} dialogs={dialogs} />
        {!direct && (
          <div className={cn(CHAT_COLUMN, 'flex px-4 md:px-5')}>
            <TtlCountdown channel={ch} canExtend={isMember && canWrite} className="mt-1" />
          </div>
        )}
        {tabsEnabled && <ChannelTabs vm={vm} tabList={tabList} conversationId={conversationId} tabs={tabs} />}
        {agentPeer && isMember && !ch.archivedAt && (
          <div className={CHAT_COLUMN}>
            <ModuleSlot name="chat.dm.top" props={{ channelId: ch.id, agentId: agentPeer.id, focusComposer: () => composerRef.current?.focus() }} />
          </div>
        )}

        {messages.isLoading || (conversationId && tabsEnabled && !tabList) ? (
          <div className="grid flex-1 place-items-center">
            <FullPageSpinner />
          </div>
        ) : (
          <MessageList
            resetKey={`${channelId}:${conversationId ?? 'main'}`}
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
            header={
              flat.length === 0 && !messages.hasNextPage ? (
                <ChannelWelcome vm={vm} conversationId={conversationId} onInvite={() => dialogs.setMembersOpen('add')} />
              ) : (
                <ChannelIntro vm={vm} currentTab={currentTab} />
              )
            }
          />
        )}

        <ChannelFooter
          vm={vm}
          conversationId={conversationId}
          currentTab={currentTab}
          tabs={tabs}
          membership={membership}
          lookup={lookup}
          composerRef={composerRef}
          send={send}
          commands={commands}
          stop={stop}
          threadOpen={Boolean(search.thread)}
        />
      </section>

      {search.thread && (
        <ThreadPanel
          key={search.thread}
          channelId={channelId}
          rootId={search.thread}
          title={direct ? title : `#${ch.name}`}
          lookup={lookup}
          directory={directory}
          actions={actions}
          canWrite={canWrite && isMember}
          canModerate={canModerate}
          highlightId={search.message ?? null}
          onClose={closeThread}
          alsoSendLabel={ch.archivedAt ? null : direct ? t('alsoSendDm') : t('alsoSendChannel', { name: ch.name })}
          conversationId={conversationId}
        />
      )}
      <ChannelDialogs vm={vm} conversationId={conversationId} dialogs={dialogs} chatDialogs={chatDialogs} tabs={tabs} />
    </div>
  );
}
