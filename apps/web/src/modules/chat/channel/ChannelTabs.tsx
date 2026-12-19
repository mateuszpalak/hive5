import type { ChatConversationSummary, Id } from '@hive/contracts';
import { TopBarSlot, useCompactChrome } from '@/shell';
import { ConversationTabs } from '../components/ConversationTabs';
import type { ConversationList } from '../types';
import type { ChannelViewModel } from './channel-view-model';
import type { ConversationTabsState } from './use-conversation-tabs';

export function ChannelTabs({ vm, tabList, conversationId, tabs }: { vm: ChannelViewModel; tabList: ConversationList | undefined; conversationId: Id | null; tabs: ConversationTabsState }) {
  const compact = useCompactChrome();
  const { channel, me, direct, isMember, canWrite } = vm;
  const people = (channel.members ?? []).filter((m) => m.kind === 'user');
  const canDeleteTabs = direct && isMember && people.length === 1 && people[0]?.id === me;
  const tabsProps = {
    list: tabList,
    activeId: conversationId,
    canWrite: canWrite && !channel.archivedAt,
    creating: tabs.createTab.isPending,
    onSelect: (id: Id | null) => id !== conversationId && tabs.selectTab(id),
    onNew: () => tabs.createTab.mutate(),
    onRename: (c: ChatConversationSummary, t: string) => tabs.updateTab.mutate({ conversation: c, patch: { title: t } }),
    onClose: tabs.closeTab,
    onArchive: tabs.archiveTab,
    onReopen: tabs.reopenTab,
    ...(canDeleteTabs ? { onDelete: (c: ChatConversationSummary) => tabs.setDeletingTab(c) } : {}),
  };
  if (compact) return null;
  return (
    <>
      <TopBarSlot name="center">
        <ConversationTabs variant="bar" {...tabsProps} />
      </TopBarSlot>
      <ConversationTabs className="md:hidden" {...tabsProps} />
    </>
  );
}
