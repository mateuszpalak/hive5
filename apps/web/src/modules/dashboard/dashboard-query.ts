import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HiveEventType } from '@hive/contracts';
import { useSession, ws } from '@/shell';
import { fetchDashboard } from './fetch';
import { DASHBOARD_EVENTS } from './logic';

export function useDashboardData(projectId: string | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: ['dashboard', org.id, projectId ?? ''] as const,
    queryFn: () => fetchDashboard(projectId),
    refetchInterval: 120_000,
  });
}

export function useDashboard(projectId: string | null) {
  const { org } = useSession();
  const qc = useQueryClient();
  const query = useDashboardData(projectId);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const refresh = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
      }, 600);
    };
    const offs = DASHBOARD_EVENTS.map((type) => ws.on(type as HiveEventType, refresh));
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, org.id]);
  return query;
}
