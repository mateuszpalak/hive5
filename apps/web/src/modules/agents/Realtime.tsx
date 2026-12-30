import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSession, useWsEvent, useWsStatus, noteAgentStatus, noteRunEvent } from '@/shell';
import { agentKeys } from './api';

const WORK_REFRESH_MS = 400;

function useWorkRealtime() {
  const qc = useQueryClient();
  const { org } = useSession();
  const connection = useWsStatus();
  const missedEvents = useRef(false);
  const wasOpen = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = () => {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      void qc.invalidateQueries({ queryKey: ['agents', 'work'] });
    }, WORK_REFRESH_MS);
  };
  useEffect(() => {
    if (connection !== 'open') {
      missedEvents.current = wasOpen.current;
      return;
    }
    wasOpen.current = true;
    if (missedEvents.current) void qc.invalidateQueries({ queryKey: agentKeys.work(org.id) });
    missedEvents.current = false;
  }, [connection, qc, org.id]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
  useWsEvent('agent.status.changed', refresh);
  useWsEvent('agent.run.started', refresh);
  useWsEvent('agent.approval.requested', refresh);
  useWsEvent('agent.approval.decided', refresh);
  useWsEvent('agent.plan.changed', refresh);
  useWsEvent('agent.limit_pause.changed', refresh);
  useWsEvent('agent.flow_budget.changed', refresh);
}

export function AgentsRealtime() {
  const qc = useQueryClient();
  const { org, user } = useSession();
  useWorkRealtime();
  const invalidateList = () => void qc.invalidateQueries({ queryKey: agentKeys.list(org.id) });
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
  useWsEvent('agent.status_line.changed', ({ agentId }) => {
    invalidateList();
    void qc.invalidateQueries({ queryKey: agentKeys.detail(agentId) });
  });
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
    void qc.invalidateQueries({ queryKey: agentKeys.chatApprovalsAll });
  };
  useWsEvent('agent.approval.requested', invalidateApprovals);
  useWsEvent('agent.approval.decided', invalidateApprovals);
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
