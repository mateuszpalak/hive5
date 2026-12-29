import { FileText, Forward, Info, LogOut, Search, Users } from 'lucide-react';
import type { ChannelDocumentToggle } from '@/shell';
import type { MenuItem } from '@/ui';
import { chatViewMessages } from './view.messages';

const { t } = chatViewMessages;

export interface HeaderMenuOptions {
  search: () => void;
  members?: { count: number; open: () => void };
  notifications?: MenuItem[];
  document?: ChannelDocumentToggle;
  openDetails?: () => void;
  handoff?: () => void;
  leave?: () => void;
}

export function headerMenuItems(o: HeaderMenuOptions): MenuItem[] {
  const items: MenuItem[] = [
    ...(o.members ? [{ label: t('membersCount', { count: o.members.count }), icon: <Users />, onSelect: o.members.open }] : []),
    { label: t('search'), icon: <Search />, onSelect: o.search },
    ...(o.document
      ? [
          {
            label: o.document.label,
            icon: <FileText />,
            ...(o.document.hasContent ? { hint: <span className="block size-1.5 rounded-full bg-honey" aria-hidden /> } : {}),
            onSelect: o.document.toggle,
          },
        ]
      : []),
    ...(o.openDetails ? [{ label: t('channelDetails'), icon: <Info />, onSelect: o.openDetails }] : []),
    ...(o.handoff ? [{ label: t('handoff'), icon: <Forward />, onSelect: o.handoff }] : []),
  ];
  if (o.notifications?.length) items.push({ type: 'separator' }, ...o.notifications);
  if (o.leave) items.push({ type: 'separator' }, { label: t('leaveDm'), icon: <LogOut />, onSelect: o.leave, danger: true });
  return items;
}
