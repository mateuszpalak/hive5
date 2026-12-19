import type { ReactNode, RefObject } from 'react';
import { Archive, ArchiveRestore, Eye } from 'lucide-react';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { composerTargetKey, matchesMedia, ModuleSlot, useCompactChrome, useTyping } from '@/shell';
import { Button } from '@/ui';
import { Composer, type ComposerHandle, type ComposerProps } from '../components/Composer';
import { ConversationStateBar } from '../components/ConversationStateBar';
import { ContinuedImportLine, ImportedConversationBar } from '../components/ImportedConversationBar';
import { TypingLine } from '../components/TypingLine';
import { agentsAnswerIn, type NameLookup } from '../format';
import { useAgentBatching } from '../store';
import { afterDaysLabel } from '../ttl';
import { CHAT_COLUMN } from '../appearance/appearance';
import { chatViewMessages } from '../view.messages';
import type { ChannelViewModel } from './channel-view-model';
import type { ConversationTabsState } from './use-conversation-tabs';
import type { useChannelMembership } from './use-channel-ui';

const { t, rich } = chatViewMessages;

export interface ChannelFooterProps {
  vm: ChannelViewModel;
  conversationId: Id | null;
  currentTab: ChatConversationSummary | undefined;
  tabs: ConversationTabsState;
  membership: ReturnType<typeof useChannelMembership>;
  lookup: NameLookup;
  composerRef: RefObject<ComposerHandle | null>;
  send: ComposerProps['onSubmit'];
  commands: ComposerProps['commands'];
  stop: ComposerProps['stop'];
  threadOpen: boolean;
}

function ChannelComposer({ vm, conversationId, currentTab, lookup, composerRef, send, commands, stop, threadOpen }: ChannelFooterProps) {
  const { channel, direct, title, canWrite, isMember, agentPeer } = vm;
  const channelId = channel.id;
  const typing = useTyping(channelId);
  const compact = useCompactChrome();
  const batching = useAgentBatching(channelId, null, conversationId);
  const tabImport = currentTab?.import ?? null;
  const agentTools = agentsAnswerIn(channel)
    ? {
        channelId: channel.id,
        channelName: channel.name,
        composerKey: composerTargetKey({ channelId, conversationId }),
        direct,
        agentId: agentPeer?.id ?? null,
        canWrite: canWrite && isMember,
        archived: Boolean(channel.archivedAt),
        projectId: channel.projectId,
        continuedSession: Boolean(tabImport?.continuedAt),
      }
    : null;
  return (
    <>
      {tabImport?.continuedAt && <ContinuedImportLine meta={tabImport} />}
      <TypingLine entries={typing} lookup={lookup} waiting={batching} />
      <Composer
        ref={composerRef}
        channelId={channelId}
        conversationId={conversationId}
        placeholder={direct ? t('composer.placeholderDm', { name: title }) : t('composer.placeholderChannel', { channel: channel.name })}
        disabled={!canWrite}
        onSubmit={send}
        autoFocus={!threadOpen && matchesMedia('(min-width: 768px)')}
        commands={commands}
        stop={stop}
        tools={agentTools ? <ModuleSlot name="chat.composer.tools" props={agentTools} /> : undefined}
        toolsAtStart={compact}
      />
    </>
  );
}

function stateBar(props: ChannelFooterProps): ReactNode {
  const { vm, currentTab, tabs, membership } = props;
  const { channel, canManage, canWrite, isMember, me } = vm;
  const tabImport = currentTab?.import ?? null;
  const restoreButton = (loading: boolean, onClick: () => void, label: string) => (
    <Button variant="outline" size="sm" icon={<ArchiveRestore className="size-4" />} loading={loading} onClick={onClick}>
      {label}
    </Button>
  );
  if (channel.archivedAt)
    return (
      <ConversationStateBar icon={<Archive />} actions={canManage && !channel.isDefault && restoreButton(membership.restore.isPending, () => membership.restore.mutate(), t('restoreChannel'))}>
        {channel.archiveReason === 'ttl' && channel.ttlDays ? t('archived.ttl', { after: afterDaysLabel(channel.ttlDays) }) : t('archived.channel')}
      </ConversationStateBar>
    );
  if (currentTab?.archivedAt)
    return (
      <ConversationStateBar icon={<Archive />} actions={canWrite && restoreButton(tabs.updateTab.isPending, () => tabs.reopenTab(currentTab), t('reopen'))}>
        {t('archived.tab')}
      </ConversationStateBar>
    );
  if (tabImport && !tabImport.continuedAt && currentTab)
    return <ImportedConversationBar meta={tabImport} mine={tabImport.importedBy === me} busy={tabs.continueImport.isPending} onContinue={() => tabs.continueImport.mutate(currentTab.id)} />;
  if (!isMember && channel.kind === 'public')
    return (
      <ConversationStateBar
        icon={<Eye />}
        actions={
          <Button variant="primary" size="sm" loading={membership.join.isPending} onClick={() => membership.join.mutate()}>
            {t('join')}
          </Button>
        }
      >
        {rich('browsing', { name: <span className="font-medium text-fg">#{channel.name}</span> })}
      </ConversationStateBar>
    );
  return null;
}

export function ChannelFooter(props: ChannelFooterProps) {
  return (
    <div className="shrink-0 border-line px-3 pb-3 max-md:border-t max-md:bg-panel max-md:pt-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-5 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className={CHAT_COLUMN}>{stateBar(props) ?? <ChannelComposer {...props} />}</div>
    </div>
  );
}
