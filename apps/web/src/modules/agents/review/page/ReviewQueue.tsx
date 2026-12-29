import { useMemo } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Eye, GitCompare, ShieldAlert } from 'lucide-react';
import type { ResultReviewStatus, ReviewQueueItem } from '@hive/contracts';
import { SidebarDetailLink, SidebarHeading, useSession, useWaitingDecisions } from '@/shell';
import { EmptyState, ErrorState, ListGroup, ListRow, PageHeader, Skeleton } from '@/ui';
import { relativeTime } from '../../format';
import { filesLabel } from '../diff-rows';
import { useReviewQueue } from './brief-api';
import { reviewPageMessages } from './page.messages';

const { t } = reviewPageMessages;

const QUEUE_ORDER = ['pending', 'revising', 'accepted', 'merged'] as const satisfies readonly ResultReviewStatus[];

const titleOf = (item: ReviewQueueItem) => item.title ?? t('untitled', { agent: item.agentName });

function useQueueGroups() {
  const { project } = useSession();
  const queue = useReviewQueue();
  const projectId = project?.id ?? null;
  const groups = useMemo(() => {
    const items = (queue.data ?? []).filter((item) => projectId === null || item.projectId === projectId);
    return QUEUE_ORDER.map((status) => ({ status, items: items.filter((item) => item.status === status) })).filter((g) => g.items.length > 0);
  }, [queue.data, projectId]);
  return { queue, groups };
}

function useWorkflowDecisions() {
  return useWaitingDecisions().filter((d) => d.kind === 'workflow_gate' || d.kind === 'workflow_review');
}

export function useResultsToCheck(): number {
  const { groups } = useQueueGroups();
  return groups.find((g) => g.status === 'pending')?.items.length ?? 0;
}

export function ReviewQueueSection() {
  const { groups } = useQueueGroups();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <div className="space-y-3">
      {groups.map(({ status, items }) => (
        <div key={status}>
          <SidebarHeading>{t(`group.${status}`)}</SidebarHeading>
          {items.map((item) => (
            <SidebarDetailLink
              key={item.id}
              to={`/review/${item.id}`}
              active={pathname === `/review/${item.id}`}
              label={titleOf(item)}
              detail={`${item.agentName} · ${relativeTime(item.updatedAt)}`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function QueueRow({ item }: { item: ReviewQueueItem }) {
  return (
    <ListRow
      to={`/review/${item.id}`}
      leading={<GitCompare className="size-4 text-muted" aria-hidden />}
      title={titleOf(item)}
      description={t('row', { agent: item.agentName, files: filesLabel(item.files), when: relativeTime(item.updatedAt) })}
    />
  );
}

export function ReviewQueuePage() {
  const { queue, groups } = useQueueGroups();
  const gates = useWorkflowDecisions();
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title={t('title')} description={t('hint')} width="wide" />
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-4 sm:px-6">
        {queue.isPending && <Skeleton className="h-32" />}
        {queue.isError && <ErrorState title={t('loadFailed')} error={queue.error} onRetry={() => void queue.refetch()} />}
        {queue.isSuccess && groups.length === 0 && gates.length === 0 && <EmptyState icon={<Eye />} title={t('empty')} description={t('emptyHint')} />}
        {groups.slice(0, 1).map(renderGroup)}
        {gates.length > 0 && (
          <ListGroup label={t('group.workflows')}>
            {gates.map((d) => (
              <ListRow
                key={d.key}
                to={d.link}
                leading={<ShieldAlert className="size-4 text-muted" aria-hidden />}
                title={d.title}
                description={[d.from, relativeTime(d.createdAt)].filter(Boolean).join(' · ')}
              />
            ))}
          </ListGroup>
        )}
        {groups.slice(1).map(renderGroup)}
      </div>
    </div>
  );
}

function renderGroup({ status, items }: { status: (typeof QUEUE_ORDER)[number]; items: ReviewQueueItem[] }) {
  return (
    <ListGroup key={status} label={t(`group.${status}`)}>
      {items.map((item) => (
        <QueueRow key={item.id} item={item} />
      ))}
    </ListGroup>
  );
}
