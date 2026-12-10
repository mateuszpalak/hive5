import { formatDate } from '@/lib/i18n';
import { whatsNewMessages } from './messages';
import type { Release } from './releases';

export const WHATS_NEW_MASCOT = '/mascots/team-digest.webp';

export function releaseMeta(r: Release): string {
  const date = formatDate(`${r.date}T12:00:00`, { year: 'numeric', month: 'long', day: 'numeric' });
  return whatsNewMessages.t('versionDate', { version: r.version, date });
}
