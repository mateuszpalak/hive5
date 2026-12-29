import { useMemo, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import type { DashboardData, DashboardSettings } from '@hive/contracts';
import { formatDateParts, formatTime, useSession } from '@/shell';
import { Button } from '@/ui';
import { homeMessages } from './home.messages';
import { HomeFold } from './HomeFold';
import { HomeDot } from './HomeSection';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';
import { useSpaLinks } from './spa-links';
import { buildRecap, recapRows, recapSince, type RecapGroupId } from './recap';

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
  decisionsShownElsewhere?: boolean;
  onSave: (patch: Partial<DashboardSettings>) => void;
}

export function RecapWidget({ data, settings, decisionsShownElsewhere = false, onSave }: RecapWidgetProps) {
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
  const groups = useMemo(() => buildRecap(decisionsShownElsewhere ? { ...data, decisions: [] } : data, since, Number.POSITIVE_INFINITY), [decisionsShownElsewhere, data, since]);
  const rows = useMemo(() => recapRows(groups), [groups]);
  const labels = new Map(groups.map((g) => [g.id, g.label]));

  const markSeen = () => {
    setMarkedAt(data.generatedAt);
    onSave({ recapSeenAt: { ...settings.recapSeenAt, [org.id]: data.generatedAt } });
  };

  if (rows.length === 0) return null;
  return (
    <HomeFold
      title={home.t('since.title')}
      rememberAs="since"
      summary={() => <span className="text-small text-muted">{groups.map((g) => home.t(`since.${g.id}`, { count: g.events })).join(', ')}</span>}
    >
      <div className="flex min-h-control-md items-center gap-2 text-small text-muted">
        <span className="min-w-0 flex-1 truncate">{marked ? t('recap.seenAt', { when: sinceLabel(since, data.generatedAt) }) : t('recap.lastDay')}</span>
        <Button size="sm" variant="ghost" icon={<CheckCheck className="size-4" />} onClick={markSeen}>
          {t('recap.markSeen')}
        </Button>
      </div>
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
      {rows.length > shown && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setShown((n) => n + RECAP_STEP)}>
          {home.t('since.showMore', { count: Math.min(RECAP_STEP, rows.length - shown) })}
        </Button>
      )}
    </HomeFold>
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
