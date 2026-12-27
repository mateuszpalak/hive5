import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { inboxResponseSchema } from '@hive/contracts';
import { api, platform, useSession, useWsEvent, WATCH_LIST_LIMIT } from '@/shell';
import { useDashboard } from './dashboard-query';
import { useInboxCount } from './inbox-count';
import { buildWatchSnapshot } from './watch-snapshot';

const PUBLISH_DELAY_MS = 1_000;

function WatchSync() {
  const { org } = useSession();
  const qc = useQueryClient();
  const dashboard = useDashboard(null).data;
  const key = ['dashboard', org.id, 'inbox', 'watch'] as const;
  const inbox = useQuery({
    queryKey: key,
    queryFn: () => api.get('/api/dashboard/inbox', inboxResponseSchema, { query: { filter: 'all', limit: WATCH_LIST_LIMIT } }),
  }).data;
  const unread = useInboxCount(null, true);
  useWsEvent('inbox.changed', () => void qc.invalidateQueries({ queryKey: key }));

  useEffect(() => {
    if (!dashboard) return;
    const timer = setTimeout(() => {
      platform.watch.publish(buildWatchSnapshot(dashboard, inbox?.items ?? [], unread, new Date())).catch((err: unknown) => console.warn('watch snapshot not sent', err));
    }, PUBLISH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dashboard, inbox, unread]);

  return null;
}

export function WatchPublisher() {
  return platform.watch.available ? <WatchSync /> : null;
}
