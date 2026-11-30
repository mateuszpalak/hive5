import { useMemo, useState, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import { ArrowRightLeft, BookOpen, CheckCheck, CheckCircle2, CircleAlert, Hand, MessageSquare } from 'lucide-react';
import type { DashboardData, DashboardSettings } from '@hive/contracts';
import { formatDateParts, formatTime, useSession } from '@/shell';
import { Button, Card, CardHeader, cn } from '@/ui';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';
import { buildRecap, recapCount, recapSince, type RecapGroupId, type RecapTone } from './recap';

const GROUP_ICON: Record<RecapGroupId, ReactNode> = {
  failed: <CircleAlert />,
  waiting: <Hand />,
  handoffs: <ArrowRightLeft />,
  messages: <MessageSquare />,
  done: <CheckCircle2 />,
  knowledge: <BookOpen />,
};

const TONE_TEXT: Record<RecapTone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  success: 'text-success',
  info: 'text-info',
};

/**
 * "Since your last visit": what finished, failed, opened or arrived since the last "Mark as seen"
 * (first time: the last 24 h), grouped and collapsed, each row linking to its place. Built from the
 * dashboard feed already loaded: no extra request, no model call.
 */
export function RecapWidget({ data, settings, onSave }: { data: DashboardData; settings: DashboardSettings; onSave: (patch: Partial<DashboardSettings>) => void }) {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const router = useRouter();
  // marking is instant on screen; the setting follows (server time of this feed, so clocks never disagree)
  const [markedAt, setMarkedAt] = useState<string | null>(null);
  const seenAt = [markedAt, settings.recapSeenAt?.[org.id]]
    .filter((x): x is string => !!x)
    .sort()
    .pop();
  const { since, marked } = recapSince(seenAt, new Date(data.generatedAt));
  const groups = useMemo(() => buildRecap(data, since), [data, since]);
  const total = recapCount(groups);

  const markSeen = () => {
    setMarkedAt(data.generatedAt);
    onSave({ recapSeenAt: { ...settings.recapSeenAt, [org.id]: data.generatedAt } });
  };

  return (
    <Card>
      <CardHeader
        title={total ? t('recap.titleCount', { count: total }) : t('recap.title')}
        description={marked ? t('recap.seenAt', { when: sinceLabel(since, data.generatedAt) }) : t('recap.lastDay')}
        actions={
          total > 0 ? (
            <Button size="sm" variant="ghost" icon={<CheckCheck className="size-4" />} onClick={markSeen} aria-label={t('recap.markSeen')} className="max-sm:-mr-2">
              <span className="sm:hidden">{t('recap.seen')}</span>
              <span className="max-sm:hidden">{t('recap.markSeen')}</span>
            </Button>
          ) : undefined
        }
      />
      {groups.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted">
          <CheckCheck className="size-4" /> {t('recap.nothing')}
        </p>
      ) : (
        <div className="space-y-3 p-2 pb-3">
          {groups.map((g) => (
            <section key={g.id} aria-labelledby={`recap-${g.id}`}>
              <h4 id={`recap-${g.id}`} className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-xs font-semibold text-muted">
                <span className={cn('[&>svg]:size-3.5', TONE_TEXT[g.tone])} aria-hidden>
                  {GROUP_ICON[g.id]}
                </span>
                {g.label}
                <span className="font-normal tabular-nums">· {g.events}</span>
              </h4>
              <ul>
                {g.items.map((it) => (
                  <li key={it.key}>
                    <a
                      href={it.link}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        router.history.push(it.link);
                      }}
                      className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{it.title}</span>
                          {it.count > 1 && g.id !== 'messages' && (
                            <span className="shrink-0 rounded-full bg-surface-2 px-1.5 text-xs text-muted tabular-nums" title={t('recap.events', { count: it.count })}>
                              ×{it.count}
                            </span>
                          )}
                        </span>
                        {it.detail && <span className="block truncate text-xs text-muted">{it.detail}</span>}
                      </span>
                      <span className="shrink-0 pt-px text-xs text-muted tabular-nums">{relativeTime(it.at)}</span>
                    </a>
                  </li>
                ))}
              </ul>
              {g.total > g.items.length && <p className="px-2 pt-0.5 text-xs text-muted">{t('recap.more', { count: g.total - g.items.length })}</p>}
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}

/** "today, 9:40" / "yesterday, 17:05" / "24 Nov, 8:00" in the active language */
function sinceLabel(iso: string, nowIso: string): string {
  const d = new Date(iso);
  const now = new Date(nowIso);
  const { t } = dashboardMessages;
  const time = formatTime(d);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return t('recap.today', { time });
  if (diff === 1) return t('recap.yesterday', { time });
  return t('recap.date', { date: formatDateParts(d, { day: 'numeric', month: 'short' }), time });
}
