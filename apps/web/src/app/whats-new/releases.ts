import {
  Bell,
  Bot,
  Cpu,
  Gauge,
  KeyRound,
  ListChecks,
  MessageCircle,
  Monitor,
  Radio,
  RefreshCw,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  Store,
  WandSparkles,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { ReleaseMessageKey } from './releases.messages';

export interface ReleaseHighlight {
  id: string;
  icon: LucideIcon;
  title: ReleaseMessageKey;
  body: ReleaseMessageKey;
  image?: string;
  link?: string;
}

export interface Release {
  version: string;
  date: string;
  title: ReleaseMessageKey;
  summary: ReleaseMessageKey;
  highlights: ReleaseHighlight[];
  details?: ReleaseMessageKey[];
}

export const RELEASES: readonly Release[] = [
  {
    version: '0.2.1',
    date: '2027-01-01',
    title: '0.2.1.title',
    summary: '0.2.1.summary',
    highlights: [
      { id: 'update', icon: Cpu, title: '0.2.1.h.update.title', body: '0.2.1.h.update.body', link: '/settings?tab=devices' },
      { id: 'automatic', icon: RefreshCw, title: '0.2.1.h.automatic.title', body: '0.2.1.h.automatic.body', link: '/settings?tab=devices' },
      { id: 'signed', icon: ShieldCheck, title: '0.2.1.h.signed.title', body: '0.2.1.h.signed.body' },
    ],
    details: ['0.2.1.d.1'],
  },
  {
    version: '0.2.0',
    date: '2026-12-31',
    title: '0.2.0.title',
    summary: '0.2.0.summary',
    highlights: [
      { id: 'review', icon: SearchCheck, title: '0.2.0.h.review.title', body: '0.2.0.h.review.body', link: '/review' },
      { id: 'look', icon: Sparkles, title: '0.2.0.h.look.title', body: '0.2.0.h.look.body', link: '/dashboard' },
      { id: 'wizards', icon: WandSparkles, title: '0.2.0.h.wizards.title', body: '0.2.0.h.wizards.body', link: '/settings' },
      { id: 'linear', icon: ListChecks, title: '0.2.0.h.linear.title', body: '0.2.0.h.linear.body' },
      { id: 'motion', icon: Workflow, title: '0.2.0.h.motion.title', body: '0.2.0.h.motion.body', link: '/workflows' },
    ],
    details: ['0.2.0.d.1', '0.2.0.d.2', '0.2.0.d.3', '0.2.0.d.4', '0.2.0.d.5', '0.2.0.d.6', '0.2.0.d.7'],
  },
  {
    version: '0.1.2',
    date: '2026-12-22',
    title: '0.1.2.title',
    summary: '0.1.2.summary',
    highlights: [
      { id: 'assigned', icon: ListChecks, title: '0.1.2.h.assigned.title', body: '0.1.2.h.assigned.body', link: '/' },
      { id: 'load', icon: Gauge, title: '0.1.2.h.load.title', body: '0.1.2.h.load.body' },
      { id: 'update', icon: Bell, title: '0.1.2.h.update.title', body: '0.1.2.h.update.body' },
    ],
    details: ['0.1.2.d.1', '0.1.2.d.2', '0.1.2.d.3', '0.1.2.d.4'],
  },
  {
    version: '0.1.1',
    date: '2026-12-21',
    title: '0.1.1.title',
    summary: '0.1.1.summary',
    highlights: [
      { id: 'email', icon: KeyRound, title: '0.1.1.h.email.title', body: '0.1.1.h.email.body' },
      { id: 'limits', icon: Gauge, title: '0.1.1.h.limits.title', body: '0.1.1.h.limits.body' },
      { id: 'machines', icon: Cpu, title: '0.1.1.h.machines.title', body: '0.1.1.h.machines.body' },
      { id: 'live', icon: Radio, title: '0.1.1.h.live.title', body: '0.1.1.h.live.body', link: '/' },
    ],
    details: ['0.1.1.d.1', '0.1.1.d.2', '0.1.1.d.3', '0.1.1.d.4', '0.1.1.d.5'],
  },
  {
    version: '0.1.0',
    date: '2026-12-10',
    title: '0.1.0.title',
    summary: '0.1.0.summary',
    highlights: [
      { id: 'chat', icon: MessageCircle, title: '0.1.0.h.chat.title', body: '0.1.0.h.chat.body', link: '/chat' },
      { id: 'agents', icon: Bot, title: '0.1.0.h.agents.title', body: '0.1.0.h.agents.body', link: '/agents' },
      { id: 'workflows', icon: Workflow, title: '0.1.0.h.workflows.title', body: '0.1.0.h.workflows.body', link: '/workflows' },
      { id: 'marketplace', icon: Store, title: '0.1.0.h.marketplace.title', body: '0.1.0.h.marketplace.body', link: '/marketplace' },
      { id: 'desktop', icon: Monitor, title: '0.1.0.h.desktop.title', body: '0.1.0.h.desktop.body' },
    ],
    details: ['0.1.0.d.1', '0.1.0.d.2', '0.1.0.d.3', '0.1.0.d.4', '0.1.0.d.5', '0.1.0.d.6'],
  },
];
