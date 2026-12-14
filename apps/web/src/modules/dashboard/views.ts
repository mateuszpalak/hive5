import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { useFeature, useSession, type NavView } from '@/shell';
import { useInboxCount } from './inbox-count';
import { dashboardMessages } from './messages';

export function useDashboardViews(): NavView[] {
  const { project } = useSession();
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const inbox = useInboxCount(project?.id ?? null, inboxOn);
  const { t } = dashboardMessages;
  return [{ id: 'overview', label: t('view.overview'), to: '/dashboard' }, ...(inboxOn ? [{ id: 'inbox', label: t('view.inbox'), to: '/dashboard', search: { tab: 'inbox' }, count: inbox }] : [])];
}
