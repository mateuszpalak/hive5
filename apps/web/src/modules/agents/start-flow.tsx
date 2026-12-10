import { canEnableDecideAndReport } from '@hive/contracts';
import { ApiError, useServerCapability, useSession } from '@/shell';
import { startFlowMessages } from './start-flow.messages';

const { t } = startFlowMessages;

export function useDecideAndReportAvailable(): boolean {
  const supported = useServerCapability('decide-and-report') === true;
  const { user, org } = useSession();
  if (!supported) return false;
  return canEnableDecideAndReport({ enabledBy: user.id, via: 'app', payerId: user.id, role: org.role }).ok;
}

export function decideAndReportError(err: unknown): { title: string; description: string } | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403) return { title: t('refusedTitle'), description: err.message || t('refusedBody') };
  if (err.status === 400) return { title: t('rejectedTitle'), description: err.code === 'validation_failed' || !err.message ? t('rejectedBody') : err.message };
  return null;
}
