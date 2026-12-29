import { useRef } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { inboxCountResponseSchema, type InboxResponse } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';

export const inboxCountKey = (orgId: string, projectId: string | null) => ['dashboard', orgId, 'inbox-count', projectId ?? ''] as const;

export function invalidateInbox(qc: QueryClient, orgId: string): Promise<void> {
  return Promise.all([qc.invalidateQueries({ queryKey: ['dashboard', orgId, 'inbox'] }), qc.invalidateQueries({ queryKey: ['dashboard', orgId, 'inbox-count'] })]).then(() => undefined);
}

export function useInboxCount(projectId: string | null, enabled: boolean): number {
  const { org } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: inboxCountKey(org.id, projectId),
    queryFn: () => api.get('/api/dashboard/inbox/count', inboxCountResponseSchema, { query: projectId ? { projectId } : {} }),
    enabled,
    refetchInterval: 120_000,
  });
  useWsEvent('inbox.changed', () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox-count'] }), enabled);
  return enabled ? (q.data?.count ?? 0) : 0;
}

export function useCountsWhileLoading(counts: InboxResponse['counts'] | undefined): InboxResponse['counts'] {
  const last = useRef<InboxResponse['counts']>({});
  if (counts) last.current = counts;
  return last.current;
}
