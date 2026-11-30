import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AlarmClock, Bot, CheckCircle2, Coins, StickyNote } from 'lucide-react';
import type { Reminder } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { Button, Card, CardHeader, Spinner, toast } from '@/ui';
import { SnoozeMenu } from './InboxView';
import { dueLabel, formatCost, formatTokens, turnsLabel } from './inbox-logic';
import type { DashboardUsageResponse, RemindersWidgetResponse } from './types';
import { dashboardMessages } from './messages';

/** "Reminders" (PLAN §15.1 p.2) and "Agent cost" (p.8) dashboard widgets. */

function reminderTitle(r: Reminder): string {
  if (r.target.kind === 'note') return r.note.split('\n')[0] || dashboardMessages.t('reminders.reminder');
  if (r.preview) return `${r.preview.authorName}${r.preview.channelName ? ` (${r.preview.channelName})` : ''}: ${r.preview.excerpt}`;
  return r.note || dashboardMessages.t('reminders.chatMessage');
}

function reminderLink(r: Reminder): string | null {
  if (r.target.kind !== 'message') return null;
  return r.preview?.link ?? `/chat/${r.target.channelId}?message=${r.target.messageId}${r.target.threadId ? `&thread=${r.target.threadId}` : ''}`;
}

export function RemindersWidget() {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const key = ['dashboard', org.id, 'reminders'] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<RemindersWidgetResponse>('/api/dashboard/reminders'),
    refetchInterval: 60_000,
  });
  useWsEvent('reminder.fired', () => void qc.invalidateQueries({ queryKey: key }));
  useWsEvent('reminder.changed', () => void qc.invalidateQueries({ queryKey: key }));

  const act = useMutation({
    mutationFn: (a: { id: string; kind: 'done' } | { id: string; kind: 'snooze'; remindAt: string }) =>
      a.kind === 'done'
        ? api.post(`/api/dashboard/inbox/reminders/${a.id}/done`)
        : api.post(`/api/dashboard/inbox/reminders/${a.id}/snooze`, {
            remindAt: a.remindAt,
          }),
    onSuccess: (_r, a) => {
      toast.success(a.kind === 'done' ? t('reminders.done') : t('reminders.snoozed'));
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });

  const due = q.data?.due ?? [];
  const upcoming = q.data?.upcoming ?? [];
  return (
    <Card>
      <CardHeader title={due.length ? t('reminders.titleCount', { count: due.length }) : t('reminders.title')} description={t('reminders.private')} />
      {q.isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : q.error ? (
        <p className="p-4 text-sm text-muted">{t('reminders.loadFailed')}</p>
      ) : due.length + upcoming.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted">
          <AlarmClock className="size-4" /> {t('reminders.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {due.map((r) => {
            const link = reminderLink(r);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span className="text-warning [&>svg]:size-4">{r.target.kind === 'note' ? <StickyNote /> : <AlarmClock />}</span>
                <button type="button" disabled={!link} onClick={() => link && router.history.push(link)} className="min-w-0 flex-1 text-left text-sm disabled:cursor-default">
                  <span className="block truncate font-medium">{reminderTitle(r)}</span>
                  <span className="block text-xs text-muted">{t('reminders.dueNow', { when: dueLabel(r.remindAt) })}</span>
                </button>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-4" />} disabled={act.isPending} onClick={() => act.mutate({ id: r.id, kind: 'done' })}>
                    {t('done')}
                  </Button>
                  <SnoozeMenu onSnooze={(remindAt) => act.mutate({ id: r.id, kind: 'snooze', remindAt })} />
                </div>
              </li>
            );
          })}
          {upcoming.slice(0, 5).map((r) => (
            <li key={r.id} className="flex items-center gap-2 px-4 py-2 text-sm text-muted">
              <AlarmClock className="size-4" />
              <span className="min-w-0 flex-1 truncate">{reminderTitle(r)}</span>
              <span className="shrink-0 text-xs">{dueLabel(r.remindAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function UsageWidget() {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const key = ['dashboard', org.id, 'usage'] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<DashboardUsageResponse>('/api/dashboard/usage', {
        query: { tzOffset: new Date().getTimezoneOffset() },
      }),
    refetchInterval: 5 * 60_000,
  });
  useWsEvent('agent.usage.recorded', () => void qc.invalidateQueries({ queryKey: key }));
  const d = q.data;
  const today = new Map((d?.today.perAgent ?? []).map((a) => [a.agentId, a.totals]));
  const maxDay = Math.max(0.000001, ...(d?.last7Days.perDay ?? []).map((x) => x.totals.costUsd));
  return (
    <Card>
      <CardHeader title={t('usage.title')} description={d ? (d.scope === 'org' ? t('usage.org') : t('usage.mine')) : undefined} />
      {q.isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : !d ? (
        <p className="p-4 text-sm text-muted">{t('usage.loadFailed')}</p>
      ) : (
        <div className="space-y-3 p-4 text-sm">
          <div className="grid grid-cols-2 divide-x divide-border">
            {(
              [
                ['today', t('usage.today'), d.today.totals],
                ['week', t('usage.week'), d.last7Days.totals],
              ] as const
            ).map(([id, label, totals]) => (
              <div key={id} className="min-w-0 pr-3 [&+div]:pl-4">
                <p className="flex items-center gap-1.5 text-xs text-muted">
                  <Coins className="size-3.5" /> {label}
                </p>
                <p className="mt-1 text-xl font-semibold">{formatCost(totals.costUsd, totals.costPartial)}</p>
                <p className="text-xs text-muted">
                  {t('usage.tokens', { input: formatTokens(totals.inputTokens), output: formatTokens(totals.outputTokens) })}
                  {totals.cacheReadTokens + totals.cacheWriteTokens > 0 ? t('usage.cache', { tokens: formatTokens(totals.cacheReadTokens + totals.cacheWriteTokens) }) : ''} ·{' '}
                  {turnsLabel(totals.turns)}
                </p>
              </div>
            ))}
          </div>
          <div className="flex h-10 items-end gap-1" aria-label={t('usage.chart')}>
            {d.last7Days.perDay.map((x) => (
              <span
                key={x.day}
                title={`${x.day}: ${formatCost(x.totals.costUsd, x.totals.costPartial)}`}
                className={`flex-1 rounded-sm ${x.totals.costUsd > 0 ? 'bg-accent/60' : 'bg-border'}`}
                style={{
                  // a zero day is a thin neutral baseline (all-zero weeks used to look like a dashed amber line)
                  height: x.totals.costUsd > 0 ? `${Math.max(6, (x.totals.costUsd / maxDay) * 100)}%` : '2px',
                }}
              />
            ))}
          </div>
          {d.last7Days.perAgent.length === 0 ? (
            <p className="text-muted">{t('usage.noRuns')}</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 font-medium">{t('usage.agent')}</th>
                  <th className="py-1 text-right font-medium">{t('usage.today')}</th>
                  <th className="py-1 text-right font-medium">{t('usage.week')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {d.last7Days.perAgent.slice(0, 8).map((a) => {
                  const day = today.get(a.agentId);
                  return (
                    <tr key={a.agentId}>
                      <td className="py-1.5">
                        <span className="flex items-center gap-1.5 truncate">
                          <Bot className="size-3.5 text-muted" /> {a.name}
                        </span>
                      </td>
                      <td className="py-1.5 text-right">{day ? formatCost(day.costUsd, day.costPartial) : '–'}</td>
                      <td className="py-1.5 text-right">{formatCost(a.totals.costUsd, a.totals.costPartial)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {d.last7Days.totals.costPartial && <p className="text-xs text-muted">{t('usage.partial')}</p>}
        </div>
      )}
    </Card>
  );
}
