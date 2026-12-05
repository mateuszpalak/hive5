import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRightLeft, BookOpen, CheckCheck, CheckCircle2, CircleAlert, Hand, MessageSquare } from 'lucide-react';
import type { DashboardData, DashboardSettings } from '@hive/contracts';
import { formatDateParts, formatTime, useSession } from '@/shell';
import { Button, cn, ListEmpty, ListGroup, ListRow, ListSection } from '@/ui';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';
import { useSpaLinks } from './spa-links';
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
  const spa = useSpaLinks();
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

  // a flat section (D69): one grouped list per kind, its icon and count in the small heading
  return (
    <ListSection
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
    >
      {groups.length === 0 ? (
        <ListEmpty icon={<CheckCheck />}>{t('recap.nothing')}</ListEmpty>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <section key={g.id} aria-labelledby={`recap-${g.id}`} className="space-y-1.5">
              <h4 id={`recap-${g.id}`} className="flex min-h-control-sm items-center gap-1.5 text-xs font-medium text-muted">
                <span className={cn('[&>svg]:size-3.5', TONE_TEXT[g.tone])} aria-hidden>
                  {GROUP_ICON[g.id]}
                </span>
                {g.label}
                <span className="font-normal tabular-nums">· {g.events}</span>
              </h4>
              <ListGroup onClick={spa}>
                {g.items.map((it) => (
                  <ListRow
                    key={it.key}
                    href={it.link}
                    title={it.title}
                    titleExtra={
                      it.count > 1 && g.id !== 'messages' ? (
                        <span className="tabular-nums" title={t('recap.events', { count: it.count })}>
                          ×{it.count}
                        </span>
                      ) : undefined
                    }
                    {...(it.detail ? { description: it.detail } : {})}
                    meta={<span className="tabular-nums">{relativeTime(it.at)}</span>}
                  />
                ))}
              </ListGroup>
              {g.total > g.items.length && <p className="text-xs text-muted">{t('recap.more', { count: g.total - g.items.length })}</p>}
            </section>
          ))}
        </div>
      )}
    </ListSection>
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
