import { Square } from 'lucide-react';
import type { AgentRunDetails, RunStatus } from '@hive/contracts';
import { HandoffButton, useSession } from '@/shell';
import { Button, toast } from '@/ui';
import { DecidesAloneChip } from '../agent-decisions';
import { useCancelRun } from '../api';
import { AutonomyButton } from '../autonomy';
import { RunStatusBadge } from '../components';
import { ContinuationNote } from '../continue-run';
import { PAYER_RULE_LABEL, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { RunShareButton } from '../run-share';
import { RunWhereBadge } from '../RunWhere';
import { runMessages } from '../run.messages';
import { NoRepositoryNote } from './NoRepositoryNote';

const { t } = runMessages;

export function StopButton({ runId }: { runId: string }) {
  const cancel = useCancelRun();
  return (
    <Button
      variant="outline"
      size="sm"
      icon={<Square className="size-3.5" />}
      loading={cancel.isPending}
      onClick={() => cancel.mutate(runId, { onError: (err) => toast.error(t('page.cancelFailed'), { description: (err as Error).message }) })}
    >
      {t('page.stop')}
    </Button>
  );
}

export function RunActions({ run, status, active, canCancel }: { run: AgentRunDetails; status: RunStatus; active: boolean; canCancel: boolean }) {
  const { user, hasRole } = useSession();
  return (
    <>
      {(run.actingUserId === user.id || hasRole('admin')) && <AutonomyButton place={{ runId: run.id }} title={t('page.autonomy')} />}
      <RunShareButton run={run} />
      {!active && run.actingUserId === user.id && !run.executorUserId && (status === 'failed' || status === 'cancelled') && (
        <HandoffButton
          target={{ kind: 'run', id: run.id, title: runTitle(run, 80) }}
          agentId={run.agentId}
          variant={new URLSearchParams(window.location.search).has('handoff') ? 'primary' : 'ghost'}
        />
      )}
      {canCancel && <StopButton runId={run.id} />}
    </>
  );
}

export function RunFacts({ run, status, noRepository }: { run: AgentRunDetails; status: RunStatus; noRepository?: boolean }) {
  const { user } = useSession();
  return (
    <>
      <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
      <DecidesAloneChip runId={run.id} />
      <RunWhereBadge run={run} />
      {run.provenance && <span className="truncate">{t('page.startedBy', { who: RUN_TRIGGER_LABEL[run.provenance.kind] })}</span>}
      {run.payer && (
        <span className="truncate" title={t('page.whoPays', { rule: PAYER_RULE_LABEL[run.payer.rule] })}>
          {t('page.onLimit', { who: run.payer.userId === user.id ? t('page.yours') : (run.payer.name ?? t('page.someoneElse')) })}
          {run.payer.rule === 'handoff' ? t('page.handoff') : run.payer.rule === 'automation_owner' ? t('page.automationOwner') : run.payer.rule === 'workflow' ? t('page.workflow') : ''}
        </span>
      )}
      {!run.payer && run.executorUserId && <span className="truncate">{t('page.handedOff', { who: run.executorUserId === user.id ? t('page.handedOffYou') : t('page.handedOffOther') })}</span>}
      <ContinuationNote run={run} />
      <NoRepositoryNote show={noRepository} />
    </>
  );
}
