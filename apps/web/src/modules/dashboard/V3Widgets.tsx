import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AlarmClock, CheckCircle2, StickyNote } from 'lucide-react';
import { remindersWidgetResponseSchema, dashboardUsageResponseSchema, type DashboardUsageResponse, type Reminder, errorMessage } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { Button, cn, ListGroup, ListRow, Spinner, toast } from '@/ui';
import { SnoozeMenu } from './InboxView';
import { dueLabel, formatCost, formatTokens, turnsLabel } from './inbox-logic';
import { dashboardMessages } from './messages';
import { homeMessages } from './home.messages';
import { HOME_LIST, HOME_ROW, HomeEmpty, HomeSection } from './HomeSection';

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
    queryFn: () => api.get('/api/dashboard/reminders', remindersWidgetResponseSchema),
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
    onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }),
  });

  const due = q.data?.due ?? [];
  const upcoming = q.data?.upcoming ?? [];
  return (
    <HomeSection title={due.length ? t('reminders.titleCount', { count: due.length }) : t('reminders.title')} extra={<span className="truncate text-xs text-muted">{t('reminders.private')}</span>}>
      {q.isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : q.error ? (
        <HomeEmpty>{t('reminders.loadFailed')}</HomeEmpty>
      ) : due.length + upcoming.length === 0 ? (
        <HomeEmpty>{t('reminders.empty')}</HomeEmpty>
      ) : (
        <ListGroup className={HOME_LIST}>
          {due.map((r) => {
            const link = reminderLink(r);
            const row = {
              className: HOME_ROW,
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
            return link ? <ListRow key={r.id} onClick={() => router.history.push(link)} {...row} /> : <ListRow key={r.id} {...row} />;
          })}
          {upcoming.slice(0, 5).map((r) => (
            <ListRow
              key={r.id}
              className={cn(HOME_ROW, 'min-h-10 py-1.5')}
              leading={<AlarmClock className="text-subtle" />}
              title={<span className="font-normal text-muted">{reminderTitle(r)}</span>}
              meta={<span className="tabular-nums">{dueLabel(r.remindAt)}</span>}
            />
          ))}
        </ListGroup>
      )}
    </HomeSection>
  );
}

function hasUsage({ today, last7Days }: DashboardUsageResponse): boolean {
  return [today, last7Days].some(({ totals, perAgent }) => totals.turns > 0 || totals.costUsd > 0 || totals.costPartial || perAgent.length > 0);
}

export function UsageWidget() {
  const { t } = dashboardMessages.useT();
  const home = homeMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const key = ['dashboard', org.id, 'usage'] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get('/api/dashboard/usage', dashboardUsageResponseSchema, {
        query: { tzOffset: new Date().getTimezoneOffset() },
      }),
    refetchInterval: 5 * 60_000,
  });
  useWsEvent('agent.usage.recorded', () => void qc.invalidateQueries({ queryKey: key }));
  const d = q.data;
  if (q.isLoading || (d && !hasUsage(d))) return null;
  const today = new Map((d?.today.perAgent ?? []).map((a) => [a.agentId, a.totals]));
  const days = d?.last7Days.perDay ?? [];
  const maxDay = Math.max(0.000001, ...days.map((x) => x.totals.costUsd));
  const week = d?.last7Days.totals;
  return (
    <HomeSection
      title={t('usage.title')}
      extra={week ? <span className="ml-auto font-mono text-xs text-muted">{home.t('cost.summary', { cost: formatCost(week.costUsd, week.costPartial) })}</span> : undefined}
    >
      {!d ? (
        <HomeEmpty>{t('usage.loadFailed')}</HomeEmpty>
      ) : (
        <div className="space-y-3 pt-3">
          <div className="flex h-14 items-end gap-1.5" role="img" aria-label={t('usage.chart')}>
            {days.map((x, i) => (
              <span
                key={x.day}
                title={home.t('cost.day', { day: x.day, cost: formatCost(x.totals.costUsd, x.totals.costPartial) })}
                className={cn('flex-1 rounded-[3px]', i === days.length - 1 ? 'bg-honey' : 'bg-raised')}
                style={{ height: x.totals.costUsd > 0 ? `${Math.max(8, (x.totals.costUsd / maxDay) * 100)}%` : '3px' }}
              />
            ))}
          </div>
          <p className="text-xs text-muted">
            <span>{d.scope === 'org' ? t('usage.org') : t('usage.mine')}</span>
            {' · '}
            <span
              className="font-mono"
              title={`${t('usage.tokens', { input: formatTokens(d.today.totals.inputTokens), output: formatTokens(d.today.totals.outputTokens) })} · ${turnsLabel(d.today.totals.turns)}`}
            >
              {home.t('cost.today', { cost: formatCost(d.today.totals.costUsd, d.today.totals.costPartial) })}
            </span>
          </p>
          {d.last7Days.perAgent.length === 0 ? (
            <p className="text-small text-muted">{t('usage.noRuns')}</p>
          ) : (
            <table className="w-full text-left text-small">
              <thead className="text-xs text-subtle">
                <tr className="border-b border-line">
                  <th className="py-1.5 font-medium">{t('usage.agent')}</th>
                  <th className="py-1.5 text-right font-medium">{t('usage.today')}</th>
                  <th className="py-1.5 text-right font-medium">{t('usage.week')}</th>
                </tr>
              </thead>
              <tbody>
                {d.last7Days.perAgent.slice(0, 8).map((a) => {
                  const day = today.get(a.agentId);
                  return (
                    <tr key={a.agentId} className="border-b border-line">
                      <td className="max-w-0 truncate py-1.5">{a.name}</td>
                      <td className="py-1.5 text-right font-mono text-muted">{day ? formatCost(day.costUsd, day.costPartial) : '–'}</td>
                      <td className="py-1.5 text-right font-mono">{formatCost(a.totals.costUsd, a.totals.costPartial)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {d.last7Days.totals.costPartial && <p className="text-xs text-muted">{t('usage.partial')}</p>}
        </div>
      )}
    </HomeSection>
  );
}
