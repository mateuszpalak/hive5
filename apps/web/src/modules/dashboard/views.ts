import { useMemo } from 'react';
import { PREVIEW_FEATURE_IDS, type DashboardData } from '@hive/contracts';
import { useFeature, useSession, type NavView } from '@/shell';
import { useDashboardData } from './dashboard-query';
import { useInboxCount } from './inbox-count';
import { splitDecisions } from './logic';
import { dashboardMessages } from './messages';
import { dashboardViewMessages } from './views.messages';

const DONE_COLUMN = 'done';

export function openTaskCount(data: DashboardData | undefined): number | null {
  const mine = data?.counters.tasks?.mine;
  if (!mine) return null;
  return Object.entries(mine).reduce((sum, [column, n]) => (column === DONE_COLUMN ? sum : sum + n), 0);
}

export function useDashboardViews(): NavView[] {
  const { project } = useSession();
  const projectId = project?.id ?? null;
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const inbox = useInboxCount(projectId, inboxOn);
  const data = useDashboardData(projectId).data;
  return useMemo((): NavView[] => {
    const { t } = dashboardMessages;
    const needs = data ? splitDecisions(data.decisions).decide.length : 0;
    const tasks = openTaskCount(data);
    return [
      { id: 'overview', label: t('view.overview'), to: '/dashboard' },
      { id: 'needs', label: dashboardViewMessages.t('needs'), to: '/dashboard', search: { tab: 'needs' }, count: needs, waiting: true },
      ...(inboxOn ? [{ id: 'inbox', label: t('view.inbox'), to: '/dashboard', search: { tab: 'inbox' }, count: inbox }] : []),
      ...(tasks !== null ? [{ id: 'my-tasks', label: dashboardViewMessages.t('myTasks'), to: '/tasks', search: { view: 'mine' }, count: tasks }] : []),
    ];
  }, [data, inbox, inboxOn]);
}
