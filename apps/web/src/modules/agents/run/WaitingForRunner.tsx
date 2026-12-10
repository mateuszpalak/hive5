import { Server } from 'lucide-react';
import { DeviceWaitNotice, HandoffButton, useServerAgents } from '@/shell';
import { Button, cn, toast } from '@/ui';
import { useRunnerAction, useRunnerDevices } from '../api';
import { runMessages } from '../run.messages';

const { t } = runMessages;

export function WaitingForRunner({
  runId,
  runner,
  waitUntil,
  canAct,
  canHandOff,
  handoffTitle,
  agentId,
  className,
}: {
  className?: string;
  runId: string;
  runner: string;
  waitUntil: string | null;
  canAct: boolean;
  canHandOff: boolean;
  handoffTitle: string;
  agentId: string;
}) {
  const action = useRunnerAction();
  const devices = useRunnerDevices();
  const serverAgents = useServerAgents();
  const device = runner.startsWith('device:') ? devices.data?.find((d) => d.id === runner.slice('device:'.length)) : undefined;
  const run = (a: 'resume' | 'move-to-server') =>
    action.mutate(
      { runId, action: a },
      {
        onSuccess: () => toast.success(a === 'resume' ? t('runner.resumed') : t('runner.moved')),
        onError: (err) => toast.error(a === 'resume' ? t('runner.resumeFailed') : t('runner.moveFailed'), { description: (err as Error).message }),
      },
    );
  return (
    <div className={cn(className, 'pb-3')}>
      <DeviceWaitNotice
        state="waiting"
        deadline={waitUntil}
        data-testid="run-waiting-for-device"
        actions={
          canAct || canHandOff ? (
            <>
              {canAct && serverAgents && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Server className="size-3.5" />}
                  loading={action.isPending && action.variables?.action === 'move-to-server'}
                  onClick={() => run('move-to-server')}
                >
                  {t('runner.moveToServer')}
                </Button>
              )}
              {canAct && (
                <Button size="sm" variant="outline" loading={action.isPending && action.variables?.action === 'resume'} onClick={() => run('resume')}>
                  {t('runner.resume')}
                </Button>
              )}
              {canHandOff && <HandoffButton size="sm" variant="primary" target={{ kind: 'run', id: runId, title: handoffTitle }} agentId={agentId} />}
            </>
          ) : null
        }
      >
        {device ? t('runner.deviceOffline', { name: device.name }) : t('runner.someDeviceOffline')} {t('runner.hint')}
      </DeviceWaitNotice>
    </div>
  );
}
