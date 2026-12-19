import type { Id } from '@hive/contracts';
import { HandoffDialog, ModuleSlot } from '@/shell';
import { ConfirmDialog, Dialog } from '@/ui';
import { ChatProfileDialog } from '../components/ChatProfileDialog';
import { conversationLabel } from '../conversations';
import { CreateTaskDialog } from '../dialogs/CreateTaskDialog';
import { SaveKnowledgeDialog } from '../dialogs/SaveKnowledgeDialog';
import { SearchDialog } from '../dialogs/SearchDialog';
import { ChannelOptions } from '../panel/ChannelOptions';
import { MembersDialog } from '../panel/ConversationMembers';
import { LeaveConversationDialog } from '../panel/LeaveConversation';
import type { useChatActions } from '../useChatActions';
import { chatViewMessages } from '../view.messages';
import type { ChannelViewModel } from './channel-view-model';
import type { ConversationTabsState } from './use-conversation-tabs';
import type { ChannelDialogsState } from './use-channel-ui';

const { t } = chatViewMessages;

export interface ChannelDialogsProps {
  vm: ChannelViewModel;
  conversationId: Id | null;
  dialogs: ChannelDialogsState;
  chatDialogs: ReturnType<typeof useChatActions>['dialogs'];
  tabs: ConversationTabsState;
}

function DeleteDialogs({ chatDialogs, tabs }: Pick<ChannelDialogsProps, 'chatDialogs' | 'tabs'>) {
  const { deletingTab, setDeletingTab, deleteTab } = tabs;
  return (
    <>
      <ConfirmDialog
        open={chatDialogs.deleteFor !== null}
        onClose={() => chatDialogs.setDeleteFor(null)}
        onConfirm={() => void chatDialogs.confirmDelete()}
        loading={chatDialogs.deleting}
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
    </>
  );
}

export function ChannelDialogs({ vm, conversationId, dialogs, chatDialogs, tabs }: ChannelDialogsProps) {
  const { channel, direct, canManage, canWrite, isMember, agentPeer, title, peer } = vm;
  const { handoff } = dialogs;
  return (
    <>
      {!direct && (
        <Dialog open={dialogs.detailsOpen} onClose={() => dialogs.setDetailsOpen(false)} title={t('channelDetails')} size="md">
          <ChannelOptions channel={channel} canManage={canManage} />
        </Dialog>
      )}
      {!peer && <MembersDialog channel={channel} canManage={canManage} open={Boolean(dialogs.membersOpen)} adding={dialogs.membersOpen === 'add'} onClose={() => dialogs.setMembersOpen(false)} />}
      {channel.kind === 'group_dm' && <LeaveConversationDialog channel={channel} open={dialogs.leavingDm} onClose={() => dialogs.setLeavingDm(false)} />}
      <ChatProfileDialog resetKey={channel.id} dmAgentId={channel.kind === 'dm' && peer?.kind === 'agent' ? peer.id : undefined} />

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
          onClose={() => dialogs.setHandoff(null)}
        />
      )}
      <SearchDialog open={dialogs.searching} onClose={() => dialogs.setSearching(false)} channelId={channel.id} {...(direct ? {} : { channelLabel: `#${channel.name}` })} />
      <CreateTaskDialog message={chatDialogs.taskFor} channel={channel} onClose={() => chatDialogs.setTaskFor(null)} />
      <SaveKnowledgeDialog message={chatDialogs.knowledgeFor} channel={channel} onClose={() => chatDialogs.setKnowledgeFor(null)} />
      <DeleteDialogs chatDialogs={chatDialogs} tabs={tabs} />
    </>
  );
}
