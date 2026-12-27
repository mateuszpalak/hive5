import { AtSign, Hand, Handshake, Hourglass, ListChecks, MessageCircle, MessagesSquare, Signpost, SquareTerminal, type LucideIcon } from 'lucide-react';
import { EXTERNAL_WORKSPACE_SOURCES } from '@hive/contracts';
import { formatTime, lazyRecord } from '@/lib/i18n';
import type { NoticeKind } from '../../module-api';
import { noticeMessages } from './messages';

export const NOTICE_ICON: Record<NoticeKind, LucideIcon> = {
  mention: AtSign,
  dm: MessageCircle,
  thread: MessagesSquare,
  approval: Hand,
  handoff: Handshake,
  decision: Hand,
  choice: ListChecks,
  herdr: SquareTerminal,
  orca: SquareTerminal,
  rex: SquareTerminal,
  agent_decisions: Signpost,
  agent_waiting: Hourglass,
};

export const NOTICE_KIND_LABEL: Readonly<Record<NoticeKind, string>> = lazyRecord(
  ['mention', 'dm', 'thread', 'approval', 'handoff', 'decision', 'choice', ...EXTERNAL_WORKSPACE_SOURCES, 'agent_decisions', 'agent_waiting'],
  (k) => noticeMessages.t(`kind.${k}`),
);

export function timeLabel(iso: string): string {
  const d = new Date(iso);
  return formatTime(d);
}
