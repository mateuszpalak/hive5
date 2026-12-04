import { useSyncExternalStore } from 'react';
import { Forward, Info, Search } from 'lucide-react';
import type { MenuItem } from '@/ui';
import { chatViewMessages } from './view.messages';

const { t } = chatViewMessages;

/** Tailwind's `max-sm`: below it the header hides its Search button. */
const PHONE_QUERY = '(max-width: 639.98px)';

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

const phoneNow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;

/** whether the screen is phone width (the header's own Search button is hidden) */
export function usePhoneWidth(): boolean {
  return useSyncExternalStore(subscribe, phoneNow, () => false);
}

export interface HeaderMenuOptions {
  direct: boolean;
  /** phone width: the header hides its Search button, so the menu offers it */
  phone: boolean;
  openDetails: () => void;
  search: () => void;
  /** a DM with an agent I am in */
  handoff?: () => void;
}

/**
 * The conversation header's "…" menu (D61). Its actions appear once: a header button that is on
 * screen (Search on wider screens) is not repeated here; on phones, where that button is hidden,
 * the menu holds it. "Details" stays: the name that also opens it is the title, not a button.
 */
export function headerMenuItems(o: HeaderMenuOptions): MenuItem[] {
  return [
    { label: o.direct ? t('dmDetails') : t('channelDetails'), icon: <Info />, onSelect: o.openDetails },
    ...(o.phone ? [{ label: t('search'), icon: <Search />, onSelect: o.search }] : []),
    ...(o.handoff ? [{ label: t('handoff'), icon: <Forward />, onSelect: o.handoff }] : []),
  ];
}
