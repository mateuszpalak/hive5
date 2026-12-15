import { BellRing, Contact } from 'lucide-react';
import type { NavView } from '@/shell';
import { useReminderSummary } from './reminders/hooks';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

export function useChatViews(): NavView[] {
  const due = useReminderSummary().data?.due ?? 0;
  return [
    { id: 'people', label: t('people'), to: '/chat/people', match: ['/people'], icon: Contact },
    { id: 'reminders', label: t('reminders'), to: '/chat/reminders', icon: BellRing, count: due },
  ];
}
