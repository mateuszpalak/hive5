import { useState, type ReactNode } from 'react';
import { ArrowLeft, Forward, Lock, MoreHorizontal } from 'lucide-react';
import type { AgentDetails, AgentRunDetails, RunStatus } from '@hive/contracts';
import { HandoffDialog, useSession } from '@/shell';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { AgentAvatar, RunStatusBadge } from '../components';
import { duration, formatUsage, relativeTime, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { RunShareDialog, shareMenuItem, useRunShares } from '../run-share';
import { RunUsageSummary } from '../UsagePanel';
import { runMessages } from '../run.messages';
import { pageMessages } from './page.messages';
import { Item } from './transcript-items';
import { FactChip } from './FactChip';

const { t } = runMessages;

export function RunHeader({ className, onBack, title, facts, actions, meta }: { className: string; onBack: () => void; title: string; facts: ReactNode; actions?: ReactNode; meta: ReactNode }) {
  return (
    <div data-page-header className="w-full shrink-0 border-b border-line">
      <div className={cn(className, 'pt-3 pb-3')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-[min(16rem,100%)] flex-1 items-start gap-1.5">
            <Button variant="ghost" size="icon-sm" aria-label={t('page.back')} title={t('page.back')} onClick={onBack} className="-ml-1 shrink-0">
              <ArrowLeft className="size-3.5" />
            </Button>
            <h1 className="line-clamp-2 min-w-0 text-lg font-semibold [overflow-wrap:anywhere]" title={title}>
              {title}
            </h1>
          </div>
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
            {facts}
            {actions}
          </div>
        </div>
        <div className="mt-1.5 flex min-w-0 items-center gap-2 text-small text-muted">{meta}</div>
      </div>
    </div>
  );
}

export function RunMenu({ run, canHandOff }: { run: AgentRunDetails; canHandOff: boolean }) {
  const [open, setOpen] = useState<'share' | 'handoff' | null>(null);
  const shares = useRunShares(run.id, true).data;
  const items: MenuItem[] = [...shareMenuItem(shares, () => setOpen('share')), ...(canHandOff ? [{ label: pageMessages.t('handOff'), icon: <Forward />, onSelect: () => setOpen('handoff') }] : [])];
  if (!items.length) return null;
  return (
    <>
      <Menu
        align="end"
        items={items}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="icon-sm" aria-label={pageMessages.t('more')} title={pageMessages.t('more')} data-testid="run-menu">
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
      {shares && <RunShareDialog open={open === 'share'} onClose={() => setOpen(null)} run={run} data={shares} />}
      {open === 'handoff' && <HandoffDialog target={{ kind: 'run', id: run.id, title: runTitle(run, 80) }} agentId={run.agentId} onClose={() => setOpen(null)} />}
    </>
  );
}

export function useCanHandOff(run: AgentRunDetails, status: RunStatus): boolean {
  const { user } = useSession();
  return run.actingUserId === user.id && !run.executorUserId && (status === 'failed' || status === 'cancelled');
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
        title={runTitle(run)}
        facts={
          <>
            <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
            {run.provenance && <FactChip label={t('fact.startedBy')}>{RUN_TRIGGER_LABEL[run.provenance.kind]}</FactChip>}
          </>
        }
        actions={stop}
        meta={
          <>
            {agent && <AgentAvatar agent={agent} size="sm" withStatus />}
            <p className="min-w-0 truncate">
              {agent?.name ?? t('agent')} · {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
              {usageView && run.usage ? ` · ${formatUsage(run.usage)}` : ''}
            </p>
          </>
        }
      />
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
