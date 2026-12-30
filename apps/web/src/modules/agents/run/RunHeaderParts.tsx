import { Square } from 'lucide-react';
import { errorMessage, type AgentRunDetails } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, toast } from '@/ui';
import { useCancelRun } from '../api';
import { PAYER_RULE_LABEL } from '../format';
import { runMessages } from '../run.messages';
import { FactChip } from './FactChip';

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

export function RunPayer({ run }: { run: AgentRunDetails }) {
  const { user } = useSession();
  if (run.payer?.userId === user.id) return null;
  if (run.payer) return <RunPayerFact run={run} />;
  if (!run.executorUserId) return null;
  return <FactChip label={t('fact.runBy')}>{run.executorUserId === user.id ? t('page.handedOffYou') : t('page.handedOffOther')}</FactChip>;
}
