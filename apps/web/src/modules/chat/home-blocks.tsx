import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { BellRing, Search } from 'lucide-react';
import { collapseList, SidebarHeading, SidebarItem, SidebarMore, useSession, useSidebarExpanded } from '@/shell';
import { CountBadge } from '@/ui';
import { channelTitle } from './format';
import { useLookup } from './hooks';
import { useReminderSummary } from './reminders/hooks';
import { ConversationList, ConversationRow } from './sidebar-rows';
import { isUnread, Label, LIST_LIMIT, useActiveChannelId, useVisibleChannels } from './Sidebar';
import { openChatDialog } from './store';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

export function HomeChannelsSection() {
  const { user } = useSession();
  const { channels, isLoading } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const [expanded, toggle] = useSidebarExpanded('home.channels');
  const { shown, hidden } = useMemo(
    () => (expanded ? { shown: channels, hidden: 0 } : collapseList(channels, LIST_LIMIT, (c) => c.id === active || isUnread(c, active))),
    [channels, expanded, active],
  );
  return (
    <div>
      <SidebarHeading>{t('channels')}</SidebarHeading>
      {isLoading && <p className="px-2 py-1 text-sm text-muted">{t('loading')}</p>}
      <ConversationList label={t('channels')}>
        {shown.map((c) => (
          <ConversationRow
            key={c.id}
            channel={c}
            me={user.id}
            title={channelTitle(c, user.id, lookup)}
            active={c.id === active}
            unread={isUnread(c, active)}
            onOpen={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
          />
        ))}
      </ConversationList>
      <SidebarMore hidden={hidden} expanded={expanded} onToggle={toggle} />
      {(hidden === 0 || expanded) && <SidebarItem icon={<Search />} label={t('browseChannels')} muted onClick={() => openChatDialog('browse-channels')} />}
    </div>
  );
}

export function HomeRemindersBlock() {
  const due = useReminderSummary().data?.due ?? 0;
  const navigate = useNavigate();
  if (due === 0) return null;
  return <SidebarItem icon={<BellRing />} label={<Label text={t('reminders')} unread />} trailing={<CountBadge count={due} tone="quiet" />} onClick={() => void navigate({ to: '/chat/reminders' })} />;
}
