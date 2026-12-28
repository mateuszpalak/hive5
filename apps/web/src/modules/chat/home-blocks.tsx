import { useNavigate } from '@tanstack/react-router';
import { BellRing } from 'lucide-react';
import { SidebarItem } from '@/shell';
import { CountBadge } from '@/ui';
import { useReminderSummary } from './reminders/hooks';
import { Label } from './Sidebar';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

export function HomeRemindersBlock() {
  const due = useReminderSummary().data?.due ?? 0;
  const navigate = useNavigate();
  if (due === 0) return null;
  return (
    <SidebarItem icon={<BellRing />} label={<Label text={t('remindersDue')} unread />} trailing={<CountBadge count={due} tone="quiet" />} onClick={() => void navigate({ to: '/chat/reminders' })} />
  );
}
