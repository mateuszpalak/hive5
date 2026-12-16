import { Forward, Info, LogOut, Search } from 'lucide-react';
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
  handoff?: () => void;
  leave?: () => void;
}

export function headerMenuItems(o: HeaderMenuOptions): MenuItem[] {
  const items: MenuItem[] = [
    ...(o.openDetails ? [{ label: t('channelDetails'), icon: <Info />, onSelect: o.openDetails }] : []),
    ...(o.handoff ? [{ label: t('handoff'), icon: <Forward />, onSelect: o.handoff }] : []),
    ...(o.phone ? [{ label: t('search'), icon: <Search />, onSelect: o.search }] : []),
  ];
  if (o.leave) items.push(...(items.length ? [{ type: 'separator' as const }] : []), { label: t('leaveDm'), icon: <LogOut />, onSelect: o.leave, danger: true });
  return items;
}
