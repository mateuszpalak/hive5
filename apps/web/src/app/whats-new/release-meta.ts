import { formatDate } from '@/lib/i18n';
import { whatsNewMessages } from './messages';
import type { Release } from './releases';

/** the newsboy bee with its felt newspaper: the mascot of news in Hive5 (D77) */
export const WHATS_NEW_MASCOT = '/mascots/team-digest.webp';

/** "Version 0.1.0, 10 December 2026" in the active language */
export function releaseMeta(r: Release): string {
  // noon, so no time zone moves the release day
  const date = formatDate(`${r.date}T12:00:00`, { year: 'numeric', month: 'long', day: 'numeric' });
  return whatsNewMessages.t('versionDate', { version: r.version, date });
}
