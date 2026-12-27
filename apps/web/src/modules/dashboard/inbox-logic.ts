import { reminderPresetTime, type DashboardDecision, type InboxFilter, type InboxItem, type InboxItemKind, type ReminderPreset } from '@hive/contracts';
import { formatDateParts, formatNumber, formatTime, isTypingEvent, lazyRecord } from '@/shell';
import { inboxLabelMessages } from './inbox-labels.messages';
import { dashboardMessages } from './messages';

const { t } = dashboardMessages;

export const INBOX_TABS: InboxFilter[] = ['all', 'needs_action', 'assigned', 'agent_activity', 'agent_decisions', 'reminders', 'drafts', 'project'];

export function tabLabel(f: InboxFilter): string {
  return inboxLabelMessages.t(`filter.${f}`);
}

const ITEM_KINDS = ['decision', 'task_assigned', 'agent_activity', 'agent_decision', 'reminder', 'draft'] as const satisfies readonly InboxItemKind[];

export const KIND_LABEL: Readonly<Record<InboxItemKind, string>> = lazyRecord(ITEM_KINDS, (k) => inboxLabelMessages.t(`kind.${k}`));

export function moveSelection(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return ids[0]!;
  return ids[Math.min(ids.length - 1, Math.max(0, i + delta))]!;
}

export type InboxKeyAction = 'next' | 'prev' | 'done' | 'toggleRead' | 'reply' | 'open' | 'close';

export function inboxKeyAction(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target' | 'isComposing' | 'keyCode'>): InboxKeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey || isTypingEvent(e)) return null;
  switch (e.key) {
    case 'j':
    case 'ArrowDown':
      return 'next';
    case 'k':
    case 'ArrowUp':
      return 'prev';
    case 'e':
      return 'done';
    case 'u':
      return 'toggleRead';
    case 'r':
      return 'reply';
    case 'o':
    case 'Enter':
      return 'open';
    case 'Escape':
      return 'close';
    default:
      return null;
  }
}

const shortcut = (keys: string, key: 'move' | 'reply' | 'done' | 'read' | 'open' | 'send') => ({
  keys,
  get label() {
    return t(`inbox.key.${key}`);
  },
});

export const INBOX_SHORTCUTS: { keys: string; readonly label: string }[] = [
  shortcut('j / k', 'move'),
  shortcut('r', 'reply'),
  shortcut('e', 'done'),
  shortcut('u', 'read'),
  shortcut('o', 'open'),
  shortcut('Enter', 'send'),
];

export function agentDecisionsOf(item: Pick<InboxItem, 'kind' | 'ref'>): { kind: 'agent_decision'; ref: Record<string, string> } | null {
  return item.kind === 'agent_decision' && item.ref?.['flowId'] ? { kind: 'agent_decision', ref: item.ref } : null;
}

export function inboxLinkParams(search: string): { filter: InboxFilter | null; item: string | null } {
  const q = new URLSearchParams(search);
  const f = q.get('filter');
  const item = q.get('item');
  return { filter: f && (INBOX_TABS as string[]).includes(f) ? (f as InboxFilter) : null, item: item && item.length <= 300 ? item : null };
}

export function decisionOf(item: Pick<InboxItem, 'reply'>): Pick<DashboardDecision, 'kind' | 'ref'> | null {
  if (item.reply.kind !== 'decision') return null;
  const kind = item.reply.ref['decisionKind'] as DashboardDecision['kind'] | undefined;
  return kind ? { kind, ref: item.reply.ref } : null;
}

export const stateRef = (item: Pick<InboxItem, 'id' | 'conversationId'>) => ({
  id: item.id,
  conversationId: item.conversationId,
});

export const SNOOZE_PRESETS = (['20m', '1h', '3h', 'tomorrow', 'next_week'] as const satisfies readonly ReminderPreset[]).map((id) => ({
  id,
  get label() {
    return t(`snooze.${id}`);
  },
}));

export function snoozeTime(preset: Exclude<ReminderPreset, 'custom'>, now: Date = new Date()): string {
  return reminderPresetTime(preset, now)!.toISOString();
}

export function customSnoozeTime(value: string, now: Date = new Date()): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) || d.getTime() <= now.getTime() ? null : d.toISOString();
}

export function formatCost(costUsd: number, partial = false): string {
  const digits = costUsd > 0 && costUsd < 0.1 ? 3 : 2;
  const s = formatNumber(costUsd, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
  return partial ? `≥ ${s}` : s;
}

export const turnsLabel = (n: number): string => t('turns', { count: n });

export function formatTokens(n: number): string {
  return formatNumber(n, { notation: 'compact', maximumFractionDigits: 1 });
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const mins = Math.round((now - d.getTime()) / 60_000);
  if (mins < 1) return t('time.justNow');
  if (mins < 60) return t('time.minutesAgo', { count: mins });
  if (mins < 24 * 60) return t('time.hoursAgo', { count: Math.round(mins / 60) });
  return formatDateParts(d, { day: 'numeric', month: 'short' });
}

export function dueLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const time = formatTime(d);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  if (diff === 0) return t('time.today', { time });
  if (diff === 1) return t('time.tomorrow', { time });
  if (diff === -1) return t('time.yesterday', { time });
  return formatDateParts(d, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
