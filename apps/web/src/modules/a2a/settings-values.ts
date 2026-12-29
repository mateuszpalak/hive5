import { useExposures, useRemoteAgents } from './api';
import { a2aMessages } from './messages';

const { t } = a2aMessages;

export function useA2AValue(): string | null {
  const exposures = useExposures();
  const remote = useRemoteAgents();
  if (exposures.isError || remote.isError || !exposures.data || !remote.data) return null;
  const published = exposures.data.filter((a) => a.published).length;
  const failing = remote.data.filter((a) => a.enabled && a.status !== 'ok').length;
  const parts = [t('value.published', { count: published }), t('value.remote', { count: remote.data.length })];
  if (failing) parts.push(t('value.failing', { count: failing }));
  return parts.join(' · ');
}
