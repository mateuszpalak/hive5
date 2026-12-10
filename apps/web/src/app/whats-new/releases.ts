import { LayoutPanelTop, MessageCircle, Pin, Store, Users, type LucideIcon } from 'lucide-react';
import type { ReleaseMessageKey } from './releases.messages';

/**
 * D77: the release notes, as data. One entry per app version that has something to tell (a patch
 * without user-facing changes may have none), newest first. The text lives in
 * `releases.messages.ts` (English and Polish); an entry names its keys. Adding an entry is part of
 * every release (`docs/GUIDE.md`, "Releases from GitHub Actions").
 */

export interface ReleaseHighlight {
  id: string;
  icon: LucideIcon;
  title: ReleaseMessageKey;
  /** one line */
  body: ReleaseMessageKey;
  /** an optional picture under the text (a path under `public/`) */
  image?: string;
  /** an optional in-app route the highlight opens */
  link?: string;
}

export interface Release {
  /** the app version (semver), as in `apps/desktop/package.json` */
  version: string;
  /** the release day, YYYY-MM-DD */
  date: string;
  title: ReleaseMessageKey;
  /** one sentence under the title */
  summary: ReleaseMessageKey;
  /** 3 to 5 */
  highlights: ReleaseHighlight[];
  /** "See all changes": the smaller changes, one line each */
  details?: ReleaseMessageKey[];
}

export const RELEASES: readonly Release[] = [
  {
    version: '0.1.0',
    date: '2026-12-10',
    title: '0.1.0.title',
    summary: '0.1.0.summary',
    highlights: [
      { id: 'design', icon: LayoutPanelTop, title: '0.1.0.h.design.title', body: '0.1.0.h.design.body' },
      { id: 'chat', icon: MessageCircle, title: '0.1.0.h.chat.title', body: '0.1.0.h.chat.body', link: '/chat' },
      { id: 'pins', icon: Pin, title: '0.1.0.h.pins.title', body: '0.1.0.h.pins.body', link: '/chat' },
      { id: 'marketplace', icon: Store, title: '0.1.0.h.marketplace.title', body: '0.1.0.h.marketplace.body', link: '/marketplace' },
      { id: 'members', icon: Users, title: '0.1.0.h.members.title', body: '0.1.0.h.members.body' },
    ],
    details: ['0.1.0.d.1', '0.1.0.d.2', '0.1.0.d.3', '0.1.0.d.4', '0.1.0.d.5', '0.1.0.d.6', '0.1.0.d.7', '0.1.0.d.8', '0.1.0.d.9'],
  },
];
