import { INBOX_FILTER_LABELS, REMINDER_PRESET_LABELS, reminderPresetTime, type DashboardDecision, type InboxFilter, type InboxItem, type InboxItemKind, type ReminderPreset } from '@hive/contracts';

/** Pure helpers of the Skrzynka tab (PLAN §15.1 p.9). */

export const INBOX_TABS: InboxFilter[] = ['all', 'mentions', 'threads', 'needs_action', 'agent_activity', 'reminders', 'drafts', 'project'];

export function tabLabel(f: InboxFilter): string {
  return f === 'project' ? 'Projekt' : INBOX_FILTER_LABELS[f];
}

export const KIND_LABEL: Record<InboxItemKind, string> = {
  mention: 'Wzmianka',
  dm: 'Wiadomość',
  thread_reply: 'Wątek',
  decision: 'Decyzja',
  agent_activity: 'Agent',
  reminder: 'Przypomnienie',
  draft: 'Szkic',
};

/** j/k: next/previous id in the list (stays at the ends; nothing selected → first). */
export function moveSelection(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return ids[0]!;
  return ids[Math.min(ids.length - 1, Math.max(0, i + delta))]!;
}

export type InboxKeyAction = 'next' | 'prev' | 'done' | 'toggleRead' | 'reply' | 'open' | 'close';

/** Keyboard shortcuts of the list; ignored while typing or with ⌘/Ctrl/Alt. */
export function inboxKeyAction(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>): InboxKeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const el = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
  const tag = el?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return null;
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

export const INBOX_SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'j / k', label: 'następna / poprzednia pozycja' },
  { keys: 'r', label: 'odpowiedz' },
  { keys: 'e', label: 'oznacz jako załatwione' },
  { keys: 'u', label: 'przeczytane / nieprzeczytane' },
  { keys: 'o', label: 'otwórz źródło' },
  { keys: 'Enter', label: 'wyślij odpowiedź (Shift+Enter: nowa linia)' },
];

/** The dashboard decision behind a `decision` item (for approve / reject in place). */
export function decisionOf(item: Pick<InboxItem, 'reply'>): Pick<DashboardDecision, 'kind' | 'ref'> | null {
  if (item.reply.kind !== 'decision') return null;
  const kind = item.reply.ref['decisionKind'] as DashboardDecision['kind'] | undefined;
  return kind ? { kind, ref: item.reply.ref } : null;
}

export const stateRef = (item: Pick<InboxItem, 'id' | 'conversationId'>) => ({
  id: item.id,
  conversationId: item.conversationId,
});

/** Snooze options (the custom date is a separate input). */
export const SNOOZE_PRESETS = (['20m', '1h', '3h', 'tomorrow', 'next_week'] as const satisfies readonly ReminderPreset[]).map((id) => ({ id, label: REMINDER_PRESET_LABELS[id] }));

export function snoozeTime(preset: Exclude<ReminderPreset, 'custom'>, now: Date = new Date()): string {
  return reminderPresetTime(preset, now)!.toISOString();
}

/** `<input type="datetime-local">` value → ISO (null when empty / not in the future). */
export function customSnoozeTime(value: string, now: Date = new Date()): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) || d.getTime() <= now.getTime() ? null : d.toISOString();
}

const usd = new Intl.NumberFormat('pl-PL', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const usdSmall = new Intl.NumberFormat('pl-PL', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});
const compact = new Intl.NumberFormat('pl-PL', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Cost with a "≥" when some turns had no cost data (the sum is a lower bound). */
export function formatCost(costUsd: number, partial = false): string {
  const s = costUsd > 0 && costUsd < 0.1 ? usdSmall.format(costUsd) : usd.format(costUsd);
  return partial ? `≥ ${s}` : s;
}

/** Polish plural of "turn": 1 tura, 2–4 tury, 5+ tur (12–14 → tur, 22–24 → tury). */
export function pluralPl(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (abs === 1) return one;
  const d = abs % 10;
  const dd = abs % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

export const turnsLabel = (n: number): string => `${n.toLocaleString('pl-PL')} ${pluralPl(n, 'tura', 'tury', 'tur')}`;

export function formatTokens(n: number): string {
  return compact.format(n);
}

/** Relative time in Polish ("przed chwilą", "5 min temu", "3 h temu", "12 lis"; just now, ago, a date). */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const mins = Math.round((now - d.getTime()) / 60_000);
  if (mins < 1) return 'przed chwilą';
  if (mins < 60) return `${mins} min temu`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h temu`;
  return d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
}

/** Future time for reminders in Polish ("dziś 15:00", "jutro 9:00", "pon., 1 gru, 9:00"). */
export function dueLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('pl-PL', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  if (diff === 0) return `dziś ${time}`;
  if (diff === 1) return `jutro ${time}`;
  if (diff === -1) return `wczoraj ${time}`;
  return d.toLocaleString('pl-PL', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
