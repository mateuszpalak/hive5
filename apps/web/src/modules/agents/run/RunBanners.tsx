import { Hand } from 'lucide-react';
import { payerBlockReason, type AgentRunDetails, type RunStatus } from '@hive/contracts';
import { DeviceWaitNotice } from '@/shell';
import { cn } from '@/ui';
import { ApprovalCard } from '../ApprovalCard';
import { runTitle } from '../format';
import { RunLimitPause } from '../limit-cards';
import type { AgentApproval } from '../types';
import { runMessages } from '../run.messages';
import { WaitingForRunner } from './WaitingForRunner';

const { t } = runMessages;

interface BannersProps {
  run: AgentRunDetails;
  approvals: AgentApproval[];
  status: RunStatus;
  column: string;
  isStarter: boolean;
  canAct: boolean;
}

export function RunBanners({ run, approvals, status, column, isStarter, canAct }: BannersProps) {
  return (
    <>
      {status === 'waiting_for_runner' && (
        <WaitingForRunner
          className={column}
          runId={run.id}
          runner={run.runner}
          waitUntil={run.runnerWaitUntil ?? null}
          queuePosition={run.runnerWaitReason === 'busy' ? (run.queuePosition ?? 1) : null}
          canAct={canAct}
          canHandOff={isStarter && !run.executorUserId}
          handoffTitle={runTitle(run, 80)}
          agentId={run.agentId}
        />
      )}
      {status === 'failed' && isStarter && payerBlockReason(run.error) === 'no_runner' && (
        <div className={cn(column, 'pb-3')}>
          <DeviceWaitNotice state="blocked" noDevice data-testid="run-no-device">
            {t('runner.blocked')}
          </DeviceWaitNotice>
        </div>
      )}
      {status === 'blocked' && approvals.length === 0 && <RunLimitPause runId={run.id} blocked className={cn(column, 'pb-3')} />}
      {status === 'blocked' && approvals.length > 0 && (
        <div role="alert" className={cn(column, 'space-y-2 pb-3')}>
          <p className="flex items-center gap-2 text-sm font-medium">
            <Hand className="size-4 text-waiting-ink" />
            {isStarter ? t('page.waitingForYou') : t('page.waitingForStarter')}
          </p>
          {approvals.map((a) => (
            <ApprovalCard key={a.id} approval={a} compact />
          ))}
        </div>
      )}
    </>
  );
}
