import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { InboxCountResponse } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';

/**
 * Query key of the Inbox tab's counter. Deliberately not under `['dashboard', org, 'inbox']`: the
 * Inbox list patches those queries optimistically as paged lists. It is still under
 * `['dashboard', org]`, so the dashboard's live events (decisions, chat messages, runs) refresh it.
 */
export const inboxCountKey = (orgId: string, projectId: string | null) => ['dashboard', orgId, 'inbox-count', projectId ?? ''] as const;

/** Refetch the Inbox list and the tab's counter (after a read / done / snooze or a sent reply). */
export function invalidateInbox(qc: QueryClient, orgId: string): Promise<void> {
  return Promise.all([qc.invalidateQueries({ queryKey: ['dashboard', orgId, 'inbox'] }), qc.invalidateQueries({ queryKey: ['dashboard', orgId, 'inbox-count'] })]).then(() => undefined);
}

/**
 * The number on the Dashboard's Inbox tab: items that are unread or still need action (each once),
 * in the app's project context, as the server counts them (`GET /api/dashboard/inbox/count`).
 * Live: refetched on `inbox.changed` (read / done / snooze, new mentions, reminders) and with the
 * dashboard's events. 0 while the Inbox preview is off (nothing is fetched then).
 */
export function useInboxCount(projectId: string | null, enabled: boolean): number {
  const { org } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: inboxCountKey(org.id, projectId),
    queryFn: () => api.get<InboxCountResponse>('/api/dashboard/inbox/count', { query: projectId ? { projectId } : {} }),
    enabled,
    refetchInterval: 120_000,
  });
  useWsEvent('inbox.changed', () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox-count'] }), enabled);
  return enabled ? (q.data?.count ?? 0) : 0;
}
