import { useSyncExternalStore } from 'react';
import { Forward, Info, LogOut, Search, Users } from 'lucide-react';
import type { MenuItem } from '@/ui';
import { chatViewMessages } from './view.messages';

const { t } = chatViewMessages;

const PHONE_QUERY = '(max-width: 639.98px)';

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

const phoneNow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;

export function usePhoneWidth(): boolean {
  return useSyncExternalStore(subscribe, phoneNow, () => false);
}

export interface HeaderMenuOptions {
  phone: boolean;
  search: () => void;
  openDetails?: () => void;
  members?: () => void;
  handoff?: () => void;
  leave?: () => void;
}

export function headerMenuItems(o: HeaderMenuOptions): MenuItem[] {
  const items: MenuItem[] = [
    ...(o.openDetails ? [{ label: t('channelDetails'), icon: <Info />, onSelect: o.openDetails }] : []),
    ...(o.phone && o.members ? [{ label: t('members'), icon: <Users />, onSelect: o.members }] : []),
    ...(o.phone ? [{ label: t('search'), icon: <Search />, onSelect: o.search }] : []),
    ...(o.handoff ? [{ label: t('handoff'), icon: <Forward />, onSelect: o.handoff }] : []),
  ];
  if (o.leave) items.push(...(items.length ? [{ type: 'separator' as const }] : []), { label: t('leaveDm'), icon: <LogOut />, onSelect: o.leave, danger: true });
  return items;
}
