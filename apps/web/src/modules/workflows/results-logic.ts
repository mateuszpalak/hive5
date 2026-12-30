import { FACTORY_MIN_SAMPLE, REWORK_CAUSES, type FactoryMeasure, type FactoryMedian, type FactoryResultPullRequest, type FactoryResults } from '@hive/contracts';
import { formatNumber } from '@/shell';
import { resultsMessages } from './results.messages';

const { t } = resultsMessages;

const MINUTE = 60_000;
const HOURS_SHOWN_BEFORE_DAYS = 48;

export function formatSpan(ms: number): string {
  const total = Math.round(ms / MINUTE);
  if (total < 1) return t('spanUnderMinute');
  if (total < 60) return t('spanMinutes', { minutes: total });
  const hours = Math.floor(total / 60);
  if (hours < HOURS_SHOWN_BEFORE_DAYS) return t('spanHours', { hours, minutes: total % 60 });
  return t('spanDays', { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function formatCost(usd: number, partial: boolean): string {
  const digits = usd > 0 && usd < 0.1 ? 3 : 2;
  const text = `$${formatNumber(usd, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  return partial ? `≥ ${text}` : text;
}

export function periodStart(days: number, now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

export interface MeasureView {
  value: string | null;
  notes: string[];
}

function medianView(figure: FactoryMedian, format: (value: number) => string, leftOut: 'noCost' | 'notRecorded', extra: string[] = []): MeasureView {
  return {
    value: figure.median === null ? null : format(figure.median),
    notes: [...(figure.count ? [t('medianOf', { count: figure.count })] : []), ...extra, ...(figure.leftOut ? [t(leftOut, { count: figure.leftOut })] : [])],
  };
}

function firstTimeView({ accepted, ended, leftOut }: FactoryResults['firstTime']): MeasureView {
  const enough = ended >= FACTORY_MIN_SAMPLE;
  const ratio = t('acceptedOf', { accepted, ended });
  return {
    value: ended === 0 ? null : enough ? formatNumber(accepted / ended, { style: 'percent', maximumFractionDigits: 0 }) : ratio,
    notes: [...(enough ? [ratio] : []), ...(leftOut ? [t('notRecorded', { count: leftOut })] : [])],
  };
}

export function measureView(measure: FactoryMeasure, r: FactoryResults): MeasureView {
  switch (measure) {
    case 'merged':
      return {
        value: formatNumber(r.merged),
        notes: [
          ...(r.closedUnmerged ? [t('closedUnmerged', { count: r.closedUnmerged })] : []),
          ...(r.open ? [t('openNow', { count: r.open })] : []),
          ...(r.unchecked ? [t('unchecked', { count: r.unchecked })] : []),
        ],
      };
    case 'lead_time':
      return medianView(r.leadTimeMs, formatSpan, 'notRecorded');
    case 'cost':
      return medianView(r.costUsd, (usd) => formatCost(usd, r.costUsd.partial > 0), 'noCost', r.costUsd.partial ? [t('costPartial')] : []);
    case 'first_time':
      return firstTimeView(r.firstTime);
    case 'rework': {
      const causes = REWORK_CAUSES.filter((cause) => r.rework.causes[cause] > 0).map((cause) => t(`cause.${cause}`, { count: r.rework.causes[cause] }));
      const total = r.rework.total ? [`${t('roundsTotal', { count: r.rework.total })} (${causes.join(', ')})`] : [];
      return medianView(r.rework, (rounds) => formatNumber(rounds, { maximumFractionDigits: 1 }), 'notRecorded', total);
    }
    case 'waiting':
      return medianView(r.waitingMs, formatSpan, 'notRecorded');
  }
}

export function pullRequestFigure(measure: FactoryMeasure, pr: FactoryResultPullRequest): string | null {
  switch (measure) {
    case 'merged':
      return null;
    case 'lead_time':
      return formatSpan(pr.leadTimeMs);
    case 'cost':
      return pr.costUsd === null ? t('rowNoCost') : formatCost(pr.costUsd, pr.costPartial);
    case 'first_time':
    case 'rework':
      return pr.rework === null ? t('rowNotRecorded') : pr.rework === 0 ? t('noRework') : t('reworkRounds', { count: pr.rework });
    case 'waiting':
      return pr.waitingMs === null ? t('rowNotRecorded') : formatSpan(pr.waitingMs);
  }
}
