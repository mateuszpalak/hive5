import { useMemo } from 'react';
import { PREVIEW_FEATURE_IDS, waitingDecisions } from '@hive/contracts';
import { useFeature, useSession, type NavView } from '@/shell';
import { useDashboardData } from './dashboard-query';
import { useInboxCount } from './inbox-count';
import { homeMessages } from './home.messages';
import { dashboardMessages } from './messages';
import { dashboardViewMessages } from './views.messages';

export function useDecisionsWaiting(): number {
  const { project } = useSession();
  const data = useDashboardData(project?.id ?? null).data;
  return data ? waitingDecisions(data.decisions).length : 0;
}

export function useDashboardViews(): NavView[] {
  const { project } = useSession();
  const projectId = project?.id ?? null;
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const inbox = useInboxCount(projectId, inboxOn);
  const needs = useDecisionsWaiting();
  return useMemo((): NavView[] => {
    const { t } = dashboardMessages;
    return [
      { id: 'overview', label: t('view.overview'), to: '/dashboard' },
      { id: 'needs', label: dashboardViewMessages.t('needs'), to: '/dashboard', search: { tab: 'needs' }, count: needs, countLabel: homeMessages.t('needs.count', { count: needs }), waiting: true },
      ...(inboxOn ? [{ id: 'inbox', label: t('view.inbox'), to: '/dashboard', search: { tab: 'inbox' }, count: inbox, countLabel: dashboardViewMessages.t('inboxCount', { count: inbox }) }] : []),
    ];
  }, [needs, inbox, inboxOn]);
}
