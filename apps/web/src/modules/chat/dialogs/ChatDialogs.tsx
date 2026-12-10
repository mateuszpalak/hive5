import { ReminderDialog } from '../reminders/ReminderDialog';
import { globalDialog, openChatDialog, useGlobalDialog } from '../store';
import { BrowseChannelsDialog } from './BrowseChannelsDialog';
import { CreateChannelDialog } from './CreateChannelDialog';
import { NewDmDialog } from './NewDmDialog';

export function ChatDialogs() {
  const current = useGlobalDialog();
  const close = () => globalDialog.set(null);
  return (
    <>
      <CreateChannelDialog open={current === 'create-channel'} onClose={close} />
      <BrowseChannelsDialog open={current === 'browse-channels'} onClose={close} onCreate={() => openChatDialog('create-channel')} />
      <NewDmDialog open={current === 'new-dm'} onClose={close} />
      <ReminderDialog />
    </>
  );
}
