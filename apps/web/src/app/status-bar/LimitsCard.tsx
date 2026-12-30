import { cn } from '@/ui';
import { LIMIT_LEVEL_LABEL } from '@/ui/limit-meter';
import { LOAD_INK } from './BarItem';
import { LIMIT_TONE, type BarLimit } from './format';
import { statusBarMessages } from './messages';

const MIN_VISIBLE_PERCENT = 2;

function LimitRow({ limit }: { limit: BarLimit }) {
  const { t } = statusBarMessages;
  const { label, used, level, renewsIn, renewsAt } = limit;
  const tone = LIMIT_TONE[level];
  return (
    <span data-testid={`limit-row-${limit.id}`} className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate font-medium">{label}</span>
        <span className="flex shrink-0 items-baseline gap-2">
          {tone !== 'ok' && <span className={LOAD_INK[tone]}>{LIMIT_LEVEL_LABEL[level]}</span>}
          <span className={cn('text-base leading-none font-semibold tabular-nums', LOAD_INK[tone])}>{used === null ? t('limit.unknown') : `${used}%`}</span>
        </span>
      </span>
      <span aria-hidden className="h-2 overflow-hidden rounded-full bg-line">
        {used !== null && used > 0 && <span className={cn('block h-full rounded-full', tone === 'critical' ? 'bg-danger' : 'bg-honey')} style={{ width: `${Math.max(MIN_VISIBLE_PERCENT, used)}%` }} />}
      </span>
      {renewsIn && (
        <span className="flex justify-between gap-4 text-muted tabular-nums">
          <span>{renewsIn}</span>
          <span className="text-subtle">{renewsAt}</span>
        </span>
      )}
    </span>
  );
}

export function LimitsCard({ limits }: { limits: BarLimit[] }) {
  const { t } = statusBarMessages;
  const updated = limits[0]?.updated;
  return (
    <span data-testid="limits-card" className="flex w-72 flex-col gap-4 py-1 whitespace-normal">
      {limits.map((l) => (
        <LimitRow key={l.id} limit={l} />
      ))}
      <span className="flex justify-between gap-4 text-subtle">
        <span>{t('limits.open')}</span>
        {updated && <span className="tabular-nums">{updated}</span>}
      </span>
    </span>
  );
}
