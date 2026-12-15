import { SidebarAddButton } from '@/shell';
import { openChatDialog } from './store';
import { chatSidebarMessages } from './sidebar.messages';

export function NewMessageAction() {
  return <SidebarAddButton label={chatSidebarMessages.t('newMessage')} onClick={() => openChatDialog('new-dm')} />;
}
