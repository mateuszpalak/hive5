import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { waitingInOrder } from '@hive/contracts';
import { needsPath, needsReturnOf, nextInQueue } from '@/lib/needs-return';
import { useDashboardFetcher } from './module-provided';
import { useSession } from './session';
import { statusDashboardKey } from './status-bar/data';

export function NeedsReturnWatcher() {
  const qc = useQueryClient();
  const router = useRouter();
  const { org, project } = useSession();
  const projectId = project?.id ?? null;
  const fetchDashboard = useDashboardFetcher();
  const historyState = useRouterState({ select: (s) => s.location.state });
  const latest = useRef(historyState);
  latest.current = historyState;

  useEffect(() => {
    const openedFrom = needsReturnOf(historyState);
    if (!openedFrom || !fetchDashboard) return;
    const goToNext = async () => {
      const queryKey = statusDashboardKey(org.id, projectId);
      await qc.cancelQueries({ queryKey, exact: true });
      const data = await qc.fetchQuery({ queryKey, queryFn: () => fetchDashboard(projectId), staleTime: 0 });
      const waiting = waitingInOrder(data.decisions).map((d) => d.key);
      if (latest.current !== historyState || waiting.includes(openedFrom.key)) return;
      router.history.push(needsPath(nextInQueue(openedFrom.queue, waiting)));
    };
    return qc.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || !event.mutation.meta?.answersADecision) return;
      void goToNext().catch(() => {});
    });
  }, [historyState, fetchDashboard, org.id, projectId, qc, router]);

  return null;
}
