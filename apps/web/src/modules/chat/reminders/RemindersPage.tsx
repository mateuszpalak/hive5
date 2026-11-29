import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlarmClock, BellRing, Check, Clock, ExternalLink, MoreHorizontal, NotebookPen, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { Reminder } from '@hive/contracts';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Menu, PageHeader, Tabs, type MenuItem } from '@/ui';
import type { ReminderListStatus } from '../types';
import { openReminderDialog, useReminderActions, useReminders, useReminderSummary } from './hooks';
import { formatRemindAt, presetLabel, presetWhen, QUICK_PRESETS, relativeTime } from './time';

type Tab = Extract<ReminderListStatus, 'due' | 'pending' | 'done'>;

const EMPTY: Record<Tab, { title: string; description: string }> = {
  due: { title: 'Nic na teraz', description: 'Gdy nadejdzie czas przypomnienia, pojawi się tutaj i zostanie, dopóki go nie załatwisz.' },
  pending: { title: 'Brak zaplanowanych przypomnień', description: 'Na wiadomości wybierz „Przypomnij mi później” albo dodaj zwykłą notatkę.' },
  done: { title: 'Brak zakończonych przypomnień', description: 'Tu trafiają przypomnienia oznaczone jako zrobione.' },
};

/** /chat/reminders — the person's reminders (PLAN §15.1 p.2): due, scheduled, done. */
export function RemindersPage() {
  const summary = useReminderSummary().data;
  const [tab, setTab] = useState<Tab | null>(null);
  const current: Tab = tab ?? (summary && summary.due === 0 ? 'pending' : 'due');
  const list = useReminders(current);
  const [deleting, setDeleting] = useState<Reminder | null>(null);
  const actions = useReminderActions();

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader
        icon={<BellRing />}
        title="Przypomnienia"
        description={summary?.next ? `Następne: ${formatRemindAt(summary.next)}` : 'Widzisz je tylko Ty.'}
        actions={
          <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => openReminderDialog({ mode: 'note' })}>
            Nowe przypomnienie
          </Button>
        }
      />
      <div className="px-4 pt-3 sm:px-6">
        <Tabs<Tab>
          value={current}
          onChange={setTab}
          items={[
            { id: 'due', label: 'Do załatwienia', ...(summary?.due ? { badge: <Badge tone="danger">{summary.due}</Badge> } : {}) },
            { id: 'pending', label: 'Zaplanowane' },
            { id: 'done', label: 'Zakończone' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-6">
        {list.isLoading ? (
          <FullPageSpinner />
        ) : list.isError ? (
          <EmptyState icon={<AlarmClock />} title="Nie udało się wczytać przypomnień" description={(list.error as Error).message} />
        ) : !list.data?.reminders.length ? (
          <EmptyState icon={<AlarmClock />} {...EMPTY[current]} />
        ) : (
          <ul className="mx-auto max-w-3xl divide-y divide-border rounded-xl border border-border">
            {list.data.reminders.map((r) => (
              <ReminderRow key={r.id} reminder={r} actions={actions} onDelete={() => setDeleting(r)} />
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) actions.remove.mutate(deleting.id, { onSettled: () => setDeleting(null) });
        }}
        loading={actions.remove.isPending}
        danger
        title="Usunąć przypomnienie?"
        description="Tej operacji nie można cofnąć."
        confirmLabel="Usuń"
      />
    </div>
  );
}

function snoozeItems(reminder: Reminder, snooze: (when: ReturnType<typeof presetWhen>) => void): MenuItem[] {
  return [
    { type: 'label', label: reminder.status === 'done' ? 'Przypomnij ponownie' : 'Odłóż' },
    ...QUICK_PRESETS.map((p): MenuItem => {
      const { label, hint } = presetLabel(p);
      return { label, hint, icon: <Clock />, onSelect: () => snooze(presetWhen(p)) };
    }),
    { label: 'Własna data…', icon: <AlarmClock />, onSelect: () => openReminderDialog({ mode: 'snooze', reminder }) },
  ];
}

function ReminderRow({ reminder: r, actions, onDelete }: { reminder: Reminder; actions: ReturnType<typeof useReminderActions>; onDelete: () => void }) {
  const navigate = useNavigate();
  const due = r.status === 'fired';
  const done = r.status === 'done';
  const cancelled = r.status === 'cancelled';
  const p = r.preview;
  const isMessage = r.target.kind === 'message';
  const when = done
    ? `Zakończone ${formatRemindAt(r.completedAt ?? r.updatedAt)}`
    : cancelled
      ? 'Wiadomość została usunięta'
      : due
        ? `Przypomnienie ${relativeTime(r.firedAt ?? r.remindAt)} · ${formatRemindAt(r.remindAt)}`
        : `${formatRemindAt(r.remindAt)} · ${relativeTime(r.remindAt)}`;
  const open = p ? () => void navigate({ to: p.link }) : undefined;
  const snooze = (when: ReturnType<typeof presetWhen>) => (done ? actions.reopen : actions.snooze).mutate({ id: r.id, when });

  return (
    <li className="flex items-start gap-3 px-3 py-3 sm:px-4" data-reminder-id={r.id}>
      <span className={due ? 'mt-0.5 text-danger' : 'mt-0.5 text-muted'}>{isMessage ? <BellRing className="size-4" /> : <NotebookPen className="size-4" />}</span>
      <div className="min-w-0 flex-1">
        {r.note && <p className="text-sm font-medium break-words text-fg">{r.note}</p>}
        {isMessage &&
          (p ? (
            <button type="button" onClick={open} className="mt-0.5 block w-full text-left">
              <span className="text-xs text-subtle">
                {p.authorName} · {p.channelName}
              </span>
              <span className="line-clamp-2 text-sm text-muted">{p.excerpt}</span>
            </button>
          ) : (
            <p className="text-sm text-subtle italic">Wiadomość nie jest już dostępna</p>
          ))}
        <p className={due ? 'mt-1 text-xs font-medium text-danger' : 'mt-1 text-xs text-subtle'}>
          {when}
          {r.snoozeCount > 0 && !done && ` · odłożone ${r.snoozeCount}×`}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {p && (
          <Button variant="ghost" size="icon-sm" aria-label="Otwórz wiadomość" title="Otwórz wiadomość" onClick={open}>
            <ExternalLink className="size-4" />
          </Button>
        )}
        {!done && !cancelled && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Oznacz jako zrobione"
            title="Zrobione"
            loading={actions.complete.isPending && actions.complete.variables === r.id}
            onClick={() => actions.complete.mutate(r.id)}
          >
            <Check className="size-4" />
          </Button>
        )}
        <Menu
          align="end"
          items={[
            ...(!cancelled ? snoozeItems(r, snooze) : []),
            ...(!cancelled ? [{ type: 'separator' as const }] : []),
            ...(done ? [{ label: 'Przywróć na jutro', icon: <RotateCcw />, onSelect: () => snooze(presetWhen('tomorrow')) }] : []),
            { label: 'Usuń', icon: <Trash2 />, danger: true, onSelect: onDelete },
          ]}
          trigger={(props) => (
            <Button {...props} variant="ghost" size="icon-sm" aria-label={done ? 'Więcej akcji' : 'Odłóż i więcej'} title={done ? 'Więcej' : 'Odłóż'}>
              {done || cancelled ? <MoreHorizontal className="size-4" /> : <AlarmClock className="size-4" />}
            </Button>
          )}
        />
      </div>
    </li>
  );
}
