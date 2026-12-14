import type { ReactNode } from 'react';
import { ArrowLeft, Lock } from 'lucide-react';
import type { AgentDetails, AgentRunDetails, RunStatus } from '@hive/contracts';
import { TopBarSlot } from '@/shell';
import { Button, cn } from '@/ui';
import { AgentAvatar, RunStatusBadge } from '../components';
import { duration, formatUsage, relativeTime, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { RunUsageSummary } from '../UsagePanel';
import { runMessages } from '../run.messages';
import { Item } from './transcript-items';
import { FactChip } from './FactChip';

const { t } = runMessages;

export function RunHeader({
  className,
  onBack,
  avatar,
  title,
  meta,
  actions,
  children,
}: {
  className: string;
  onBack: () => void;
  avatar: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div data-page-header className="w-full shrink-0 border-b border-line">
      <div className={cn(className, 'pt-3 pb-3.5 sm:pt-4')}>
        <div className="flex min-w-0 items-center gap-2 text-small text-muted">
          <Button variant="ghost" size="icon-sm" aria-label={t('page.back')} title={t('page.back')} onClick={onBack} className="-ml-1 shrink-0">
            <ArrowLeft className="size-3.5" />
          </Button>
          {avatar}
          <p className="min-w-0 flex-1 truncate">{meta}</p>
        </div>
        <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-2">
          <h1 className="line-clamp-2 min-w-[min(14rem,100%)] flex-1 text-lg font-semibold [overflow-wrap:anywhere] sm:text-xl">{title}</h1>
          {actions && (
            <>
              <div className="flex w-full flex-wrap items-center gap-2 md:hidden">{actions}</div>
              <TopBarSlot name="actions">
                <div className="flex items-center gap-2 pr-1">{actions}</div>
              </TopBarSlot>
            </>
          )}
        </div>
        {children && <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-1.5">{children}</div>}
      </div>
    </div>
  );
}

export function PrivateRun({
  run,
  agent,
  status,
  active,
  onBack,
  stop,
}: {
  run: AgentRunDetails;
  agent: AgentDetails | null;
  status: RunStatus;
  active: boolean;
  onBack: () => void;
  stop: ReactNode;
}) {
  const usageView = run.privateView === 'usage';
  return (
    <div className="flex h-full flex-col" data-testid="run-private">
      <RunHeader
        className="mx-auto w-full max-w-3xl px-4 sm:px-6"
        onBack={onBack}
        avatar={agent && <AgentAvatar agent={agent} size="sm" withStatus />}
        title={runTitle(run)}
        meta={
          <>
            {agent?.name ?? t('agent')} · {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {usageView && run.usage ? ` · ${formatUsage(run.usage)}` : ''}
          </>
        }
        actions={
          <>
            <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
            {stop}
          </>
        }
      >
        {run.provenance && <FactChip label={t('fact.startedBy')}>{RUN_TRIGGER_LABEL[run.provenance.kind]}</FactChip>}
      </RunHeader>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pt-4 pb-4 sm:px-6 sm:pb-6">
          <div className="card-quiet flex items-start gap-3 p-3 text-sm">
            <span className="card-quiet-icon" aria-hidden>
              <Lock />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{runTitle(run)}</p>
              <p className="text-muted">{usageView ? t('page.privateUsage') : t('page.privateStatus')}</p>
            </div>
          </div>
          {usageView && <RunUsageSummary runId={run.id} />}
          {usageView && run.error && !active && <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={new Map()} />}
        </div>
      </div>
    </div>
  );
}
