import { canEnableDecideAndReport } from '@hive/contracts';
import { ApiError, useServerCapability, useSession } from '@/shell';
import { startFlowMessages } from './start-flow.messages';

const { t } = startFlowMessages;

/**
 * PLQ-561 (D57): "Decide and report" on the form that starts an agent run by hand. The form itself
 * is the shared one from `@/shell` (`DecideAndReportFields`, PLQ-600); this file holds what is
 * specific to an agent run: who sees it and how the server's refusals read.
 */

/**
 * Whether this person may switch the mode on here: the server has the capability, and the person
 * starting a run by hand is its payer (D9: the caller pays), which `canEnableDecideAndReport`
 * accepts for any org member; admins may too.
 */
export function useDecideAndReportAvailable(): boolean {
  const supported = useServerCapability('decide-and-report') === true;
  const { user, org } = useSession();
  if (!supported) return false;
  return canEnableDecideAndReport({ enabledBy: user.id, via: 'app', payerId: user.id, role: org.role }).ok;
}

/** A refusal of the server (403 who may, 400 settings) as a clear message, or null for other errors. */
export function decideAndReportError(err: unknown): { title: string; description: string } | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403) return { title: t('refusedTitle'), description: err.message || t('refusedBody') };
  // a schema error (`validation_failed`) says only "Invalid data": name what to check instead
  if (err.status === 400) return { title: t('rejectedTitle'), description: err.code === 'validation_failed' || !err.message ? t('rejectedBody') : err.message };
  return null;
}
