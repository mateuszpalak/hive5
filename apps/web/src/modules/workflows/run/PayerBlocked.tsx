import { useRouter } from '@tanstack/react-router';
import { errorMessage, PAYER_BLOCK_FIXES, providerLabel, type Id, type PayerBlock, type PayerBlockFix } from '@hive/contracts';
import { HandoffButton, useSession, type DecisionSlotProps } from '@/shell';
import { Button, toast } from '@/ui';
import { useRetryPayerBlocked } from '../api';
import type { Catalog, RunDetail, RunStep } from '../types';
import { payerBlockedMessages } from './payer-blocked.messages';
import { BlockedReviewers, blockedReviewersOf } from './step-boxes';

const SETTINGS_OF_FIX: Readonly<Record<Exclude<PayerBlockFix, 'free_limit'>, string>> = {
  connect_account: '/settings?tab=ai-accounts',
  add_device: '/settings?tab=devices',
  check_devices: '/settings?tab=devices',
};

interface PayerBlockActionsProps {
  runId: Id;
  nodeId: string;
  fix: PayerBlockFix;
  isPayer: boolean;
  canHandOff: boolean;
  handoffTitle: string;
  onRetried?: () => void;
}

export function PayerBlockActions({ runId, nodeId, fix, isPayer, canHandOff, handoffTitle, onRetried }: PayerBlockActionsProps) {
  const { t } = payerBlockedMessages.useT();
  const router = useRouter();
  const retry = useRetryPayerBlocked(runId);
  const tryAgain = () =>
    retry.mutate(
      { nodeId },
      {
        onSuccess: () => {
          toast.success(t('retried'));
          onRetried?.();
        },
        onError: (err) => toast.error(t('retryFailed'), { description: errorMessage(err) }),
      },
    );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isPayer && fix !== 'free_limit' && (
        <Button size="sm" variant="secondary" onClick={() => router.history.push(SETTINGS_OF_FIX[fix])}>
          {t(fix)}
        </Button>
      )}
      {isPayer && (
        <Button size="sm" variant={fix === 'free_limit' ? 'secondary' : 'ghost'} loading={retry.isPending} onClick={tryAgain}>
          {t('retry')}
        </Button>
      )}
      {canHandOff && <HandoffButton size="sm" variant={isPayer ? 'ghost' : 'secondary'} target={{ kind: 'workflow_step', id: runId, nodeId, title: handoffTitle }} />}
    </div>
  );
}

export function PayerBlockedBox({ detail, step, label, block, catalog }: { detail: RunDetail; step: RunStep; label: string; block: PayerBlock; catalog: Catalog | undefined }) {
  const { t } = payerBlockedMessages.useT();
  const { user, hasRole } = useSession();
  const { run } = detail;
  const isPayer = block.payerId === user.id;
  const canHandOff = hasRole('admin') || (run.startedBy.kind === 'user' && run.startedBy.id === user.id) || run.payer?.userId === user.id;
  const provider = providerLabel(block.provider);
  const name = catalog?.members.find((m) => m.id === block.payerId)?.name ?? t('unknownPerson');
  const reviewers = step.output?.['blockedReviewers'];
  return (
    <div role="status" className="card-quiet space-y-2 px-3 py-2.5 text-sm" data-testid="payer-blocked">
      <p>{isPayer ? t(`mine.${block.fix}`, { provider }) : t(`other.${block.fix}`, { provider, name })}</p>
      {canHandOff && <p className="text-small text-muted">{t('handOffHint')}</p>}
      <PayerBlockActions runId={run.id} nodeId={step.nodeId} fix={block.fix} isPayer={isPayer} canHandOff={canHandOff} handoffTitle={`${run.workflowName ?? 'Workflow'}: ${label}`} />
      {Array.isArray(reviewers) && <BlockedReviewers runId={run.id} nodeId={step.nodeId} reviewers={blockedReviewersOf(reviewers)} />}
    </div>
  );
}

export function PayerBlockedDecisionSlot({ decision, onDecided }: DecisionSlotProps) {
  const { runId, nodeId, handoffTitle, canHandOff } = decision.ref;
  const fix = PAYER_BLOCK_FIXES.find((f) => f === decision.ref['fix']);
  if (decision.kind !== 'workflow_blocked' || !runId || !nodeId || !fix) return null;
  return <PayerBlockActions runId={runId} nodeId={nodeId} fix={fix} isPayer canHandOff={canHandOff === 'true'} handoffTitle={handoffTitle ?? nodeId} onRetried={onDecided} />;
}
