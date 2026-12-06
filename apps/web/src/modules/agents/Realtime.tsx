import { useQueryClient } from '@tanstack/react-query';
import { useSession, useWsEvent, noteAgentStatus, noteRunEvent } from '@/shell';
import { agentKeys } from './api';

/** Keeps agent queries fresh from WS events (mounted once in the authenticated shell). */
export function AgentsRealtime() {
  const qc = useQueryClient();
  const { org, user } = useSession();
  const invalidateList = () => void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) });
  // D80: the Agents sidebar's active runs
  const invalidateActive = () => void qc.invalidateQueries({ queryKey: agentKeys.activeRuns(org.id) });

  useWsEvent('agent.created', invalidateList);
  useWsEvent('agent.deleted', ({ agentId }) => {
    invalidateList();
    qc.removeQueries({ queryKey: agentKeys.detail(agentId) });
  });
  useWsEvent('agent.updated', ({ agent }) => {
    invalidateList();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agent.id) });
  });
  useWsEvent('agent.status.changed', ({ agentId, runId }) => {
    noteAgentStatus(agentId, runId);
    invalidateList();
    invalidateActive();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
  });
  // F11: `set_status` lines (set, replaced, cleared at the end of a run)
  useWsEvent('agent.status_line.changed', ({ agentId }) => {
    invalidateList();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
  });
  // W2: a focused avatar subscribes to its run's stream; the finer moods (thinking / typing / tools) come from here
  useWsEvent('agent.run.event', ({ agentId, runId, event }) => noteRunEvent(agentId, runId, event));
  useWsEvent('agent.run.started', ({ agentId }) => {
    void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
    invalidateActive();
  });
  useWsEvent('agent.run.finished', ({ agentId, runId }) => {
    invalidateActive();
    void qc.invalidateQueries({ queryKey: agentKeys.runs(agentId) });
    void qc.invalidateQueries({ queryKey: agentKeys.run(runId) });
    void qc.invalidateQueries({ queryKey: agentKeys.workSummary(runId) });
    void qc.invalidateQueries({ queryKey: agentKeys.activity(runId) });
  });
  const invalidateApprovals = () => {
    void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) });
    // only channels with a mounted card refetch (idea F2: approvals in the conversation)
    void qc.invalidateQueries({ queryKey: agentKeys.chatApprovalsAll });
  };
  useWsEvent('agent.approval.requested', invalidateApprovals);
  useWsEvent('agent.approval.decided', invalidateApprovals);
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
