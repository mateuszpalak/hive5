import { useNavigate } from '@tanstack/react-router';
import { AlarmClock, BellRing, Check, ChevronDown, Clock, MessageSquare, MoreHorizontal, NotebookPen, RotateCcw, Trash2 } from 'lucide-react';
import type { Reminder } from '@hive/contracts';
import { Button, Menu, cn, type MenuItem } from '@/ui';
import { openReminderDialog, type useReminderActions } from './hooks';
import { formatRemindAt, presetLabel, presetWhen, QUICK_PRESETS, relativeTime } from './time';
import { chatReminderMessages } from './messages';

const { t: tr } = chatReminderMessages;

type Actions = ReturnType<typeof useReminderActions>;
type When = ReturnType<typeof presetWhen>;

function snoozeItems(reminder: Reminder, snooze: (when: When) => void): MenuItem[] {
  return [
    ...QUICK_PRESETS.map((p): MenuItem => {
      const { label, hint } = presetLabel(p);
      return { label, hint, icon: <Clock />, onSelect: () => snooze(presetWhen(p)) };
    }),
    { type: 'separator' },
    { label: tr('row.customDate'), icon: <AlarmClock />, onSelect: () => openReminderDialog({ mode: 'snooze', reminder }) },
  ];
}

function rowMenu(r: Reminder, snooze: (when: When) => void, onDelete: () => void): MenuItem[] {
  const remove: MenuItem = { label: tr('page.delete'), icon: <Trash2 />, danger: true, onSelect: onDelete };
  if (r.status === 'cancelled') return [remove];
  if (r.status === 'done')
    return [
      { type: 'label', label: tr('row.remindAgain') },
      ...snoozeItems(r, snooze),
      { type: 'separator' },
      { label: tr('row.restoreTomorrow'), icon: <RotateCcw />, onSelect: () => snooze(presetWhen('tomorrow')) },
      { type: 'separator' },
      remove,
    ];
  return [...snoozeItems(r, snooze), { type: 'separator' }, remove];
}

function whenLine(r: Reminder): string {
  if (r.status === 'done') return tr('row.finished', { when: formatRemindAt(r.completedAt ?? r.updatedAt) });
  if (r.status === 'cancelled') return tr('row.messageDeleted');
  const base = r.status === 'fired' ? tr('row.fired', { ago: relativeTime(r.firedAt ?? r.remindAt), when: formatRemindAt(r.remindAt) }) : `${formatRemindAt(r.remindAt)} · ${relativeTime(r.remindAt)}`;
  return r.snoozeCount > 0 ? base + tr('row.snoozedCount', { count: r.snoozeCount }) : base;
}

export function ReminderRow({ reminder: r, actions, onDelete }: { reminder: Reminder; actions: Actions; onDelete: () => void }) {
  const navigate = useNavigate();
  const due = r.status === 'fired';
  const done = r.status === 'done';
  const active = !done && r.status !== 'cancelled';
  const p = r.preview;
  const isMessage = r.target.kind === 'message';
  const open = p ? () => void navigate({ to: p.link }) : undefined;
  const snooze = (when: When) => (done ? actions.reopen : actions.snooze).mutate({ id: r.id, when });

  return (
    <li className="flex items-start gap-3.5 border-b border-line py-3.5" data-reminder-id={r.id}>
      <span aria-hidden className="grid size-7.5 shrink-0 place-items-center rounded-md bg-raised text-muted [&>svg]:size-4">
        {isMessage ? <BellRing /> : <NotebookPen />}
      </span>
      <div className="min-w-0 flex-1">
        {r.note && <p className="text-sm font-semibold break-words text-ink">{r.note}</p>}
        {isMessage &&
          (p ? (
            <button type="button" onClick={open} className="mt-0.5 block w-full rounded-xs text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <span className="block truncate text-small text-muted">
                {p.authorName} · {p.channelName}
              </span>
              <span className="mt-1 line-clamp-2 border-l-2 border-line-strong pl-2.5 text-sm text-muted">{p.excerpt}</span>
            </button>
          ) : (
            <p className="text-sm text-subtle italic">{tr('row.unavailable')}</p>
          ))}
        <p className={cn('mt-1.5 font-mono text-xs', due ? 'text-danger' : 'text-subtle')}>{whenLine(r)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {p && (
          <Button variant="ghost" size="icon-sm" aria-label={tr('row.openMessage')} title={tr('row.openMessage')} onClick={open}>
            <MessageSquare className="size-4" />
          </Button>
        )}
        {active && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr('row.markDone')}
            title={tr('row.done')}
            loading={actions.complete.isPending && actions.complete.variables === r.id}
            onClick={() => actions.complete.mutate(r.id)}
          >
            <Check className="size-4" />
          </Button>
        )}
        <Menu
          align="end"
          items={rowMenu(r, snooze, onDelete)}
          trigger={(props) =>
            active ? (
              <Button {...props} variant="secondary" size="sm" aria-label={tr('row.snoozeMore')} title={tr('row.snoozeMore')}>
                <span className="max-sm:sr-only">{tr('row.snooze')}</span>
                <AlarmClock className="size-3.5 sm:hidden" aria-hidden />
                <ChevronDown className="size-3.5 max-sm:hidden" aria-hidden />
              </Button>
            ) : (
              <Button {...props} variant="ghost" size="icon-sm" aria-label={tr('row.moreActions')} title={tr('row.more')}>
                <MoreHorizontal className="size-4" />
              </Button>
            )
          }
        />
      </div>
    </li>
  );
}
