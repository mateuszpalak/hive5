import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AlarmClock, Bot, CheckCircle2, Coins, StickyNote } from 'lucide-react';
import type { Reminder } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { Button, cn, ListEmpty, ListGroup, ListRow, ListSection, Spinner, toast } from '@/ui';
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
  // a flat section with a grouped list (D69): due reminders first with their actions, then the upcoming ones
  return (
    <ListSection title={due.length ? t('reminders.titleCount', { count: due.length }) : t('reminders.title')} description={t('reminders.private')}>
      {q.isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : q.error ? (
        <ListEmpty>{t('reminders.loadFailed')}</ListEmpty>
      ) : due.length + upcoming.length === 0 ? (
        <ListEmpty icon={<AlarmClock />}>{t('reminders.empty')}</ListEmpty>
      ) : (
        <ListGroup>
          {due.map((r) => {
            const link = reminderLink(r);
            const row = {
              leading: <span className="text-muted [&>svg]:size-4">{r.target.kind === 'note' ? <StickyNote /> : <AlarmClock />}</span>,
              title: reminderTitle(r),
              description: t('reminders.dueNow', { when: dueLabel(r.remindAt) }),
              actionsVisible: true,
              actions: (
                <>
                  <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-4" />} disabled={act.isPending} onClick={() => act.mutate({ id: r.id, kind: 'done' })}>
                    {t('done')}
                  </Button>
                  <SnoozeMenu onSnooze={(remindAt) => act.mutate({ id: r.id, kind: 'snooze', remindAt })} />
                </>
              ),
            };
            // a reminder of a chat message opens it; a note has nowhere to go
            return link ? <ListRow key={r.id} onClick={() => router.history.push(link)} {...row} /> : <ListRow key={r.id} {...row} />;
          })}
          {upcoming.slice(0, 5).map((r) => (
            <ListRow
              key={r.id}
              className="min-h-10 py-1.5"
              leading={<AlarmClock className="text-subtle" />}
              title={<span className="font-normal text-muted">{reminderTitle(r)}</span>}
              meta={<span className="tabular-nums">{dueLabel(r.remindAt)}</span>}
            />
          ))}
        </ListGroup>
      )}
    </ListSection>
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
  // a flat section (D69): the totals as quiet stat rows with tabular numerals and a neutral 7-day strip,
  // the per-agent table in the same faint well
  return (
    <ListSection title={t('usage.title')} description={d ? (d.scope === 'org' ? t('usage.org') : t('usage.mine')) : undefined}>
      {q.isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : !d ? (
        <ListEmpty>{t('usage.loadFailed')}</ListEmpty>
      ) : (
        <div className="space-y-3">
          <ListGroup>
            {(
              [
                ['today', t('usage.today'), d.today.totals],
                ['week', t('usage.week'), d.last7Days.totals],
              ] as const
            ).map(([id, label, totals]) => (
              <ListRow
                key={id}
                leading={<Coins className="text-muted" />}
                title={label}
                description={
                  <span className="tabular-nums">
                    {t('usage.tokens', { input: formatTokens(totals.inputTokens), output: formatTokens(totals.outputTokens) })}
                    {totals.cacheReadTokens + totals.cacheWriteTokens > 0 ? t('usage.cache', { tokens: formatTokens(totals.cacheReadTokens + totals.cacheWriteTokens) }) : ''} ·{' '}
                    {turnsLabel(totals.turns)}
                  </span>
                }
                meta={<span className="text-sm font-semibold text-fg tabular-nums">{formatCost(totals.costUsd, totals.costPartial)}</span>}
              />
            ))}
            <li className="px-4 py-3">
              <div className="flex h-8 items-end gap-1" aria-label={t('usage.chart')}>
                {d.last7Days.perDay.map((x) => (
                  <span
                    key={x.day}
                    title={`${x.day}: ${formatCost(x.totals.costUsd, x.totals.costPartial)}`}
                    className={cn('flex-1 rounded-xs', x.totals.costUsd > 0 ? 'bg-fg/25' : 'bg-border')}
                    style={{
                      // a zero day is a thin neutral baseline (all-zero weeks used to look like a dashed line)
                      height: x.totals.costUsd > 0 ? `${Math.max(6, (x.totals.costUsd / maxDay) * 100)}%` : '2px',
                    }}
                  />
                ))}
              </div>
            </li>
          </ListGroup>
          {d.last7Days.perAgent.length === 0 ? (
            <p className="text-sm text-muted">{t('usage.noRuns')}</p>
          ) : (
            <div className="rounded-xl bg-fill px-4 py-2">
              <table className="w-full text-left text-xs">
                <thead className="text-muted">
                  <tr>
                    <th className="py-1.5 font-medium">{t('usage.agent')}</th>
                    <th className="py-1.5 text-right font-medium">{t('usage.today')}</th>
                    <th className="py-1.5 text-right font-medium">{t('usage.week')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-faint">
                  {d.last7Days.perAgent.slice(0, 8).map((a) => {
                    const day = today.get(a.agentId);
                    return (
                      <tr key={a.agentId}>
                        <td className="py-1.5">
                          <span className="flex items-center gap-1.5 truncate">
                            <Bot className="size-3.5 text-muted" /> {a.name}
                          </span>
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{day ? formatCost(day.costUsd, day.costPartial) : '–'}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatCost(a.totals.costUsd, a.totals.costPartial)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {d.last7Days.totals.costPartial && <p className="text-xs text-muted">{t('usage.partial')}</p>}
        </div>
      )}
    </ListSection>
  );
}
