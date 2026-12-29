import { useMemo, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import type { DashboardData, DashboardSettings } from '@hive/contracts';
import { formatDateParts, formatTime, useSession } from '@/shell';
import { Button } from '@/ui';
import { homeMessages } from './home.messages';
import { HomeDot, HomeEmpty, HomeSection } from './HomeSection';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';
import { useSpaLinks } from './spa-links';
import { buildRecap, recapCount, recapRows, recapSince, withoutWaiting, type RecapGroupId } from './recap';

const GROUP_DOT: Record<RecapGroupId, string> = {
  failed: 'bg-danger',
  waiting: 'bg-honey',
  handoffs: 'bg-honey',
  messages: 'bg-working',
  done: 'bg-done',
  knowledge: 'bg-review',
};

export const RECAP_STEP = 6;

export interface RecapWidgetProps {
  data: DashboardData;
  settings: DashboardSettings;
  waitingShownElsewhere?: boolean;
  onSave: (patch: Partial<DashboardSettings>) => void;
}

export function RecapWidget({ data, settings, waitingShownElsewhere = false, onSave }: RecapWidgetProps) {
  const { t } = dashboardMessages.useT();
  const home = homeMessages.useT();
  const { org } = useSession();
  const spa = useSpaLinks();
  const [markedAt, setMarkedAt] = useState<string | null>(null);
  const [shown, setShown] = useState(RECAP_STEP);
  const seenAt = [markedAt, settings.recapSeenAt?.[org.id]]
    .filter((x): x is string => !!x)
    .sort()
    .pop();
  const { since, marked } = recapSince(seenAt, new Date(data.generatedAt));
  const everything = useMemo(() => buildRecap(data, since, Number.POSITIVE_INFINITY), [data, since]);
  const groups = useMemo(() => (waitingShownElsewhere ? buildRecap(withoutWaiting(data), since, Number.POSITIVE_INFINITY) : everything), [waitingShownElsewhere, data, since, everything]);
  const rows = useMemo(() => recapRows(groups), [groups]);
  const labels = new Map(groups.map((g) => [g.id, g.label]));
  const total = recapCount(groups);

  const markSeen = () => {
    setMarkedAt(data.generatedAt);
    onSave({ recapSeenAt: { ...settings.recapSeenAt, [org.id]: data.generatedAt } });
  };

  return (
    <HomeSection
      title={home.t('since.title')}
      extra={<span className="truncate text-xs text-muted">{marked ? t('recap.seenAt', { when: sinceLabel(since, data.generatedAt) }) : t('recap.lastDay')}</span>}
      actions={
        total > 0 ? (
          <Button size="sm" variant="ghost" icon={<CheckCheck className="size-4" />} onClick={markSeen} aria-label={t('recap.markSeen')} title={t('recap.markSeen')}>
            <span className="max-sm:sr-only">{t('recap.seen')}</span>
          </Button>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <HomeEmpty>{everything.length > 0 ? home.t('since.onlyWaiting') : t('recap.nothing')}</HomeEmpty>
      ) : (
        <ul onClick={spa}>
          {rows.slice(0, shown).map((it) => (
            <li key={it.key}>
              <a href={it.link} className="flex min-h-9 items-center gap-3 rounded-xs py-1.5 text-sm text-muted hover:bg-selected pointer-coarse:min-h-11">
                <HomeDot className={GROUP_DOT[it.group]} />
                <span className="sr-only">{labels.get(it.group)}: </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-ink">{it.title}</span>
                  {it.detail && <span> {it.detail}</span>}
                  {it.count > 1 && it.group !== 'messages' && (
                    <span className="font-mono text-xs" title={t('recap.events', { count: it.count })}>
                      {' '}
                      ×{it.count}
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-mono text-xs text-subtle">{relativeTime(it.at)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {rows.length > shown && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setShown((n) => n + RECAP_STEP)}>
          {home.t('since.showMore', { count: Math.min(RECAP_STEP, rows.length - shown) })}
        </Button>
      )}
    </HomeSection>
  );
}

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
