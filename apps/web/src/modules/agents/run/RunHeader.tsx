import type { ReactNode } from 'react';
import { ArrowLeft, Lock } from 'lucide-react';
import type { AgentDetails, AgentRunDetails, RunStatus } from '@hive/contracts';
import { Button, cn } from '@/ui';
import { AgentAvatar, RunStatusBadge } from '../components';
import { duration, formatUsage, relativeTime, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { RunUsageSummary } from '../UsagePanel';
import { runMessages } from '../run.messages';
import { Item } from './transcript-items';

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
    <div data-page-header className="w-full shrink-0">
      <div className={cn(className, 'space-y-2 pt-4 pb-3 sm:pt-6')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-[min(14rem,100%)] flex-1 items-center gap-3">
            <Button variant="ghost" size="icon" aria-label={t('page.back')} onClick={onBack} className="-ml-2 shrink-0">
              <ArrowLeft className="size-4" />
            </Button>
            {avatar}
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-lg sm:text-xl">{title}</h1>
              <p className="truncate text-sm text-muted">{meta}</p>
            </div>
          </div>
          {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {children && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">{children}</div>}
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
        avatar={agent && <AgentAvatar agent={agent} size="md" withStatus />}
        title={agent?.name ?? t('agent')}
        meta={
          <>
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {usageView && run.usage ? ` · ${formatUsage(run.usage)}` : ''}
          </>
        }
        actions={stop}
      >
        <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
        {run.provenance && <span className="truncate">{t('page.startedBy', { who: RUN_TRIGGER_LABEL[run.provenance.kind] })}</span>}
      </RunHeader>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pt-1 pb-4 sm:px-6 sm:pb-6">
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
