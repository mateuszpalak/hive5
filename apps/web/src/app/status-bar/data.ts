import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEVICE_METRICS_REPORT_SECONDS, deviceLoadResponseSchema, type DashboardData, type DashboardDecision, type HiveEventType } from '@hive/contracts';
import { api } from '@/lib/api';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { useWsEvent, useWsStatus } from '@/lib/hooks';
import { ws } from '@/lib/ws';
import { platform } from '@/platform';
import { useDashboardFetcher } from '../module-provided';
import { useSession } from '../session';
import { syncingRepos } from './format';

const STATUS_EVENTS: HiveEventType[] = [
  'agent.approval.requested',
  'agent.approval.decided',
  'agent.plan.changed',
  'agent.proposal.changed',
  'agent.limit_pause.changed',
  'agent.chain_brake.changed',
  'agent.flow_budget.changed',
  'chat.decision.changed',
  'agent.status.changed',
  'agent.run.finished',
  'agent.review.changed',
  'workflow.run.updated',
  'workflow.approval.requested',
  'workflow.approval.decided',
  'workflow.review.requested',
  'workflow.review.decided',
  'workflow.deploy_check.changed',
  'team.handoff.changed',
  'runner.device.changed',
];

const REFRESH_DEBOUNCE_MS = 1500;
export const HOST_POLL_MS = 5_000;
const HEALTH_POLL_MS = 60_000;

export const statusDashboardKey = (orgId: string, projectId: string | null) => ['dashboard', orgId, projectId ?? ''] as const;

const NOTHING_WAITS: readonly DashboardDecision[] = [];

export function useWaitingDecisions(): readonly DashboardDecision[] {
  return useStatusDashboard(true).data?.decisions ?? NOTHING_WAITS;
}

export function useStatusDashboard(enabled: boolean) {
  const { org, user, project } = useSession();
  const projectId = project?.id ?? null;
  const qc = useQueryClient();
  const key = statusDashboardKey(org.id, projectId);
  const fetchDashboard = useDashboardFetcher();
  const query = useQuery({ queryKey: key, queryFn: fetchDashboard ? () => fetchDashboard(projectId) : skipToken, enabled, refetchInterval: 120_000, staleTime: 30_000 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        void qc.invalidateQueries({ queryKey: statusDashboardKey(org.id, projectId), exact: true });
      }, REFRESH_DEBOUNCE_MS);
    };
    const offs = STATUS_EVENTS.map((type) => ws.on(type, refresh));
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, org.id, projectId, enabled]);
  useWsEvent(
    'agent.provider.limits',
    ({ userId, limits }) => {
      if (userId !== user.id) return;
      qc.setQueryData<DashboardData>(key, (prev) => (prev ? { ...prev, limits } : prev));
    },
    enabled,
  );
  return query;
}

export function useHostMetrics(enabled: boolean) {
  return useQuery({
    queryKey: ['status-bar', 'host-metrics'],
    queryFn: () => platform.hostMetrics(),
    enabled: enabled && platform.hostMetricsAvailable,
    refetchInterval: HOST_POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: 0,
  });
}

export const machinesLoadKey = (orgId: string) => ['status-bar', 'machines-load', orgId] as const;

export function useMachinesLoad(enabled: boolean) {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = machinesLoadKey(org.id);
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: key, exact: true }), enabled);
  return useQuery({
    queryKey: key,
    queryFn: async () => (await api.get('/api/runners/devices/load', deviceLoadResponseSchema)).machines,
    enabled,
    refetchInterval: DEVICE_METRICS_REPORT_SECONDS * 1000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export function useServerHealth(enabled: boolean) {
  const status = useWsStatus();
  const query = useQuery({
    queryKey: SERVER_HEALTH_KEY,
    queryFn: fetchServerHealth,
    enabled,
    refetchInterval: HEALTH_POLL_MS,
    retry: false,
    staleTime: 30_000,
  });
  const { refetch } = query;
  useEffect(() => {
    if (enabled && status === 'open') void refetch();
  }, [status, enabled, refetch]);
  return query;
}

export function useAppVersion(enabled: boolean) {
  return useQuery({ queryKey: ['status-bar', 'app-version'], queryFn: () => platform.appVersion(), enabled: enabled && platform.isNative, staleTime: Infinity });
}

export function useCodeSync(enabled: boolean): string[] {
  const [repos, setRepos] = useState<ReadonlyMap<string, string>>(new Map());
  useWsEvent('knowledge.code.status', ({ repo }) => setRepos((prev) => syncingRepos(prev, repo)), enabled);
  return [...repos.values()];
}

export function useBrowserOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener('online', cb);
      window.addEventListener('offline', cb);
      return () => {
        window.removeEventListener('online', cb);
        window.removeEventListener('offline', cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

export function useLocalDeviceId(enabled: boolean) {
  return useQuery({
    queryKey: ['status-bar', 'local-device'],
    queryFn: async () => (await platform.localDevice())?.deviceId ?? null,
    enabled: enabled && platform.isNative,
    staleTime: 60_000,
  });
}
