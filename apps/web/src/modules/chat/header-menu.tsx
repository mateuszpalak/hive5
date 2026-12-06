import { useSyncExternalStore } from 'react';
import { Forward, Info, LogOut, Search, Users } from 'lucide-react';
import type { MenuItem } from '@/ui';
import { chatViewMessages } from './view.messages';

const { t } = chatViewMessages;

/** Tailwind's `max-sm`: below it the header hides its Members and Search buttons. */
const PHONE_QUERY = '(max-width: 639.98px)';

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

const phoneNow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;

/** whether the screen is phone width (the header's own Members and Search buttons are hidden) */
export function usePhoneWidth(): boolean {
  return useSyncExternalStore(subscribe, phoneNow, () => false);
}

export interface HeaderMenuOptions {
  /** phone width: the header hides its Members and Search buttons, so the menu offers them */
  phone: boolean;
  search: () => void;
  /** a channel: "Channel settings" (name, topic, project, temporary channel, leave / archive; D78) */
  openDetails?: () => void;
  /** the conversation has a Members button (channels and group DMs; a 1:1 DM has none) */
  members?: () => void;
  /** a DM with an agent I am in */
  handoff?: () => void;
  /** a group DM I am in */
  leave?: () => void;
}

/**
 * The conversation header's "…" menu (D61, D75). Its actions appear once: a header button that is
 * on screen (Members and Search on wider screens) is not repeated here; on phones, where those
 * buttons are hidden, the menu holds them. "Channel settings" stays: the name that also opens it is
 * the title, not a button. A DM has no details dialog: notifications are the bell, members the
 * Members button, tabs the tab bar, the chat look Settings → Appearance. An empty menu is not shown.
 */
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
