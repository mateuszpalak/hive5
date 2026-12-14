import { useState } from 'react';
import { AlarmClock, Plus } from 'lucide-react';
import type { Reminder } from '@hive/contracts';
import { Button, ConfirmDialog, EmptyState, FullPageSpinner, ListEmpty, PageHeader, Tabs } from '@/ui';
import type { ReminderListStatus } from '../types';
import { openReminderDialog, useReminderActions, useReminders, useReminderSummary } from './hooks';
import { ReminderRow } from './ReminderRow';
import { formatRemindAt, relativeTime } from './time';
import { chatReminderMessages } from './messages';

const { t: tr } = chatReminderMessages;

type Tab = Extract<ReminderListStatus, 'due' | 'pending' | 'done'>;

function DueCount({ count }: { count: number }) {
  return <span className="font-mono text-xs text-danger tabular-nums">{count}</span>;
}

export function RemindersPage() {
  const summary = useReminderSummary().data;
  const [tab, setTab] = useState<Tab | null>(null);
  const current: Tab = tab ?? (summary && summary.due === 0 ? 'pending' : 'due');
  const list = useReminders(current);
  const [deleting, setDeleting] = useState<Reminder | null>(null);
  const actions = useReminderActions();
  const next = summary?.next ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="narrow"
        title={tr('page.title')}
        description={next ? `${tr('page.next', { when: formatRemindAt(next) })} · ${relativeTime(next)}` : tr('page.private')}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openReminderDialog({ mode: 'note' })}>
            {tr('page.new')}
          </Button>
        }
      />
      <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
        <div className="border-b border-line pb-2">
          <Tabs<Tab>
            value={current}
            onChange={setTab}
            items={[
              { id: 'due', label: tr('tab.due'), ...(summary?.due ? { badge: <DueCount count={summary.due} /> } : {}) },
              { id: 'pending', label: tr('tab.pending') },
              { id: 'done', label: tr('tab.done') },
            ]}
          />
        </div>
      </div>
      <div className="mx-auto min-h-0 w-full max-w-3xl flex-1 overflow-y-auto px-4 pb-6 sm:px-6">
        {list.isLoading ? (
          <FullPageSpinner />
        ) : list.isError ? (
          <EmptyState icon={<AlarmClock />} title={tr('page.loadFailed')} description={(list.error as Error).message} />
        ) : !list.data?.reminders.length ? (
          <ListEmpty className="mt-4" icon={<AlarmClock />}>
            <span className="block font-medium text-ink">{tr(`empty.${current}`)}</span>
            {tr(`empty.${current}Hint`)}
          </ListEmpty>
        ) : (
          <ul>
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
        title={tr('page.deleteTitle')}
        description={tr('page.deleteHint')}
        confirmLabel={tr('page.delete')}
      />
    </div>
  );
}
