import { Forward, Info, LogOut, Search, Users } from 'lucide-react';
import { useMediaQuery } from '@/shell';
import type { MenuItem } from '@/ui';
import { chatViewMessages } from './view.messages';

const { t } = chatViewMessages;

const PHONE_QUERY = '(max-width: 639.98px)';

export function usePhoneWidth(): boolean {
  return useMediaQuery(PHONE_QUERY);
}

export interface HeaderMenuOptions {
  phone: boolean;
  search: () => void;
  openDetails?: () => void;
  members?: () => void;
  handoff?: () => void;
  leave?: () => void;
  notifications?: MenuItem[];
}

export function headerMenuItems(o: HeaderMenuOptions): MenuItem[] {
  const items: MenuItem[] = [
    ...(o.openDetails ? [{ label: t('channelDetails'), icon: <Info />, onSelect: o.openDetails }] : []),
    ...(o.phone && o.members ? [{ label: t('members'), icon: <Users />, onSelect: o.members }] : []),
    ...(o.phone ? [{ label: t('search'), icon: <Search />, onSelect: o.search }] : []),
    ...(o.phone && o.handoff ? [{ label: t('handoff'), icon: <Forward />, onSelect: o.handoff }] : []),
  ];
  if (o.notifications?.length) items.push(...(items.length ? [{ type: 'separator' as const }] : []), ...o.notifications);
  if (o.leave) items.push(...(items.length ? [{ type: 'separator' as const }] : []), { label: t('leaveDm'), icon: <LogOut />, onSelect: o.leave, danger: true });
  return items;
}
