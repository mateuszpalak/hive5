import { ArrowLeft, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { riskFromRef, type DashboardDecision } from '@hive/contracts';
import { ModuleSlot } from '@/shell';
import { Button, RiskChips } from '@/ui';
import { blockedWorkLabel, DECISION_ICON } from '../DecisionsWidget';
import { relativeTime } from '../inbox-logic';
import { DECISION_LABEL, gateDecisionLink } from '../logic';
import { dashboardMessages } from '../messages';
import { needsMessages } from './messages';

const STAYS_WHERE_IT_IS_ANSWERED: ReadonlySet<DashboardDecision['kind']> = new Set(['choice']);

const TEXT_IS_IN_THE_DETAILS: ReadonlySet<DashboardDecision['kind']> = new Set(['workflow_gate', 'workflow_review']);

const hasMoreToShow = (d: DashboardDecision): boolean => (d.kind !== 'choice' && Boolean(d.ref['runId'])) || Boolean(d.ref['workflowRunId']);

interface NeedsDetailProps {
  decision: DashboardDecision;
  at: number;
  total: number;
  onBack: () => void;
  onMove: (delta: 1 | -1) => void;
  onOpen: () => void;
}

export function NeedsDetail({ decision: d, at, total, onBack, onMove, onOpen }: NeedsDetailProps) {
  const { t } = needsMessages.useT();
  const risk = d.kind === 'tool_approval' ? riskFromRef(d.ref) : null;
  const behind = blockedWorkLabel(d);
  const text = TEXT_IS_IN_THE_DETAILS.has(d.kind) ? null : d.detail;
  return (
    <article className="flex min-h-full flex-col" data-testid="needs-detail">
      <header className="z-10 space-y-3 lg:sticky lg:top-0 border-b border-line bg-bg px-4 pt-3 pb-4 sm:px-6">
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" className="-ml-1.5 lg:hidden" aria-label={t('back')} title={t('back')} icon={<ArrowLeft className="size-4" />} onClick={onBack} />
          <span className="flex min-w-0 flex-1 items-center gap-2 text-small text-muted [&>svg]:size-4 [&>svg]:shrink-0">
            {DECISION_ICON[d.kind]}
            <span className="truncate">{[DECISION_LABEL[d.kind], d.from, relativeTime(d.createdAt)].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="shrink-0 font-mono text-xs text-subtle">{t('position', { at, total })}</span>
          <Button size="icon-sm" variant="ghost" disabled={at <= 1} aria-label={t('previous')} title={t('previous')} icon={<ChevronUp className="size-4" />} onClick={() => onMove(-1)} />
          <Button size="icon-sm" variant="ghost" disabled={at >= total} aria-label={t('next')} title={t('next')} icon={<ChevronDown className="size-4" />} onClick={() => onMove(1)} />
        </div>
        <h2 className="text-lg font-medium break-words text-ink">{d.title}</h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button variant="primary" icon={<ExternalLink className="size-4" />} onClick={onOpen}>
            {dashboardMessages.t(gateDecisionLink(d) ? 'openAndDecide' : 'open')}
          </Button>
          {!STAYS_WHERE_IT_IS_ANSWERED.has(d.kind) && <p className="text-small text-muted">{t('comesBack')}</p>}
        </div>
      </header>
      <div className="space-y-5 px-4 py-5 sm:px-6">
        {(text || behind || risk) && (
          <div className="space-y-2">
            {text && <p className="text-sm break-words whitespace-pre-wrap">{text}</p>}
            {behind && <p className="text-sm text-muted first-letter:uppercase">{behind}</p>}
            <RiskChips risk={risk} />
          </div>
        )}
        {hasMoreToShow(d) ? <ModuleSlot name="dashboard.decision.details" props={{ decision: d }} /> : <p className="text-sm text-muted">{t('noMore')}</p>}
      </div>
    </article>
  );
}
