import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DashboardData, HiveEventType } from '@hive/contracts';
import { api } from '@/lib/api';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { useWsEvent, useWsStatus } from '@/lib/hooks';
import { ws } from '@/lib/ws';
import { platform } from '@/platform';
import { useSession } from '../session';
import { syncingRepos } from './format';

const STATUS_EVENTS: HiveEventType[] = [
  'agent.approval.requested',
  'agent.approval.decided',
  'agent.plan.changed',
  'agent.status.changed',
  'agent.run.finished',
  'workflow.run.updated',
  'workflow.approval.requested',
  'workflow.approval.decided',
  'workflow.review.requested',
  'workflow.review.decided',
  'team.handoff.changed',
  'runner.device.changed',
];

const REFRESH_DEBOUNCE_MS = 1500;
export const HOST_POLL_MS = 5_000;
const HEALTH_POLL_MS = 60_000;

export const statusDashboardKey = (orgId: string) => ['dashboard', orgId, ''] as const;
export const fetchStatusDashboard = () => api.get<DashboardData>('/api/dashboard', { query: {} });

export function useStatusDashboard(enabled: boolean) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const key = statusDashboardKey(org.id);
  const query = useQuery({ queryKey: key, queryFn: fetchStatusDashboard, enabled, refetchInterval: 120_000, staleTime: 30_000 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        void qc.invalidateQueries({ queryKey: ['dashboard', org.id, ''], exact: true });
      }, REFRESH_DEBOUNCE_MS);
    };
    const offs = STATUS_EVENTS.map((type) => ws.on(type, refresh));
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, org.id, enabled]);
  useWsEvent(
    'agent.provider.limits',
    ({ userId, limits }) => {
      if (userId !== user.id) return;
      qc.setQueryData<DashboardData>(['dashboard', org.id, ''], (prev) => (prev ? { ...prev, limits } : prev));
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
