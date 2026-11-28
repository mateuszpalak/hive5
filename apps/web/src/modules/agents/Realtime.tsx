import { useQueryClient } from '@tanstack/react-query';
import { useSession, useWsEvent } from '@/shell';
import { agentKeys } from './api';

/** Keeps agent queries fresh from WS events (mounted once in the authenticated shell). */
export function AgentsRealtime() {
  const qc = useQueryClient();
  const { org, user } = useSession();
  const invalidateList = () => void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) });

  useWsEvent('agent.created', invalidateList);
  useWsEvent('agent.deleted', ({ agentId }) => {
    invalidateList();
    qc.removeQueries({ queryKey: agentKeys.detail(agentId) });
  });
  useWsEvent('agent.updated', ({ agent }) => {
    invalidateList();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agent.id) });
  });
  useWsEvent('agent.status.changed', ({ agentId }) => {
    invalidateList();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
  });
  useWsEvent('agent.run.started', ({ agentId }) => void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) }));
  useWsEvent('agent.run.finished', ({ agentId, runId }) => {
    void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
    void qc.invalidateQueries({ queryKey: agentKeys.run(runId) });
    void qc.invalidateQueries({ queryKey: agentKeys.workSummary(runId) });
    void qc.invalidateQueries({ queryKey: agentKeys.activity(runId) });
  });
  useWsEvent('agent.approval.requested', () => void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) }));
  useWsEvent('agent.approval.decided', () => void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) }));
  // Konta AI lists the providers installed in the org's marketplace
  const providerInstall = ({ kind }: { kind: string }) => {
    if (kind === 'provider') void qc.invalidateQueries({ queryKey: agentKeys.providers });
  };
  useWsEvent('marketplace.installed', ({ installation }) => providerInstall(installation));
  useWsEvent('marketplace.updated', ({ installation }) => providerInstall(installation));
  useWsEvent('marketplace.settings.updated', ({ installation }) => providerInstall(installation));
  useWsEvent('marketplace.uninstalled', providerInstall);
  useWsEvent('agent.provider.changed', ({ userId, provider }) => {
    if (userId !== user.id) return;
    void qc.invalidateQueries({ queryKey: agentKeys.providerStatus(provider) });
    void qc.invalidateQueries({ queryKey: agentKeys.providerLimits(provider) });
  });
  return null;
}
