import { Square } from 'lucide-react';
import type { AgentRunDetails, RunStatus } from '@hive/contracts';
import { HandoffButton, useSession } from '@/shell';
import { Button, toast } from '@/ui';
import { DecidesAloneChip } from '../agent-decisions';
import { useCancelRun } from '../api';
import { AutonomyButton } from '../autonomy';
import { ContinuationNote } from '../continue-run';
import { PAYER_RULE_LABEL, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { RunShareButton } from '../run-share';
import { RunWhereFact } from '../RunWhere';
import { runMessages } from '../run.messages';
import { NoRepositoryNote } from './NoRepositoryNote';
import { FactChip } from './FactChip';
import { errorMessage } from '@hive/contracts';

const { t } = runMessages;

export function StopButton({ runId }: { runId: string }) {
  const cancel = useCancelRun();
  return (
    <Button
      variant="outline"
      size="sm"
      icon={<Square className="size-3.5" />}
      loading={cancel.isPending}
      onClick={() => cancel.mutate(runId, { onError: (err) => toast.error(t('page.cancelFailed'), { description: errorMessage(err) }) })}
    >
      {t('page.stop')}
    </Button>
  );
}

export function RunActions({ run, status, active, canCancel }: { run: AgentRunDetails; status: RunStatus; active: boolean; canCancel: boolean }) {
  const { user } = useSession();
  return (
    <>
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

function payerSuffix(rule: NonNullable<AgentRunDetails['payer']>['rule']): string {
  if (rule === 'handoff') return t('page.handoff');
  if (rule === 'automation_owner') return t('page.automationOwner');
  if (rule === 'workflow') return t('page.workflow');
  return '';
}

export function RunPayerFact({ run }: { run: Pick<AgentRunDetails, 'payer'> }) {
  const { user } = useSession();
  if (!run.payer) return null;
  return (
    <FactChip label={t('fact.pays')} title={t('page.whoPays', { rule: PAYER_RULE_LABEL[run.payer.rule] })}>
      {run.payer.userId === user.id ? t('fact.you') : (run.payer.name ?? t('page.someoneElse'))}
      {payerSuffix(run.payer.rule)}
    </FactChip>
  );
}

export function RunFacts({ run, noRepository }: { run: AgentRunDetails; noRepository?: boolean }) {
  const { user, hasRole } = useSession();
  return (
    <>
      {run.provenance && <FactChip label={t('fact.startedBy')}>{RUN_TRIGGER_LABEL[run.provenance.kind]}</FactChip>}
      <RunPayerFact run={run} />
      {!run.payer && run.executorUserId && <FactChip label={t('fact.runBy')}>{run.executorUserId === user.id ? t('page.handedOffYou') : t('page.handedOffOther')}</FactChip>}
      <RunWhereFact run={run} />
      {(run.actingUserId === user.id || hasRole('admin')) && <AutonomyButton place={{ runId: run.id }} title={t('page.autonomy')} fact={t('fact.autonomy')} />}
      <DecidesAloneChip runId={run.id} />
      <ContinuationNote run={run} />
      <NoRepositoryNote show={noRepository} />
    </>
  );
}
