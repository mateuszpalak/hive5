import { useRouterState } from '@tanstack/react-router';
import { Inbox, LayoutDashboard } from 'lucide-react';
import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { SidebarLink, SidebarNavGroup, useFeature } from '@/shell';
import { setDashboardTab, useDashboardTab } from './tab';

/** The Dashboard section sidebar (PLQ-445): its views: Overview and (preview) Inbox. */
export function DashboardViewsSection() {
  const onDashboard = useRouterState({ select: (s) => s.location.pathname === '/dashboard' });
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const tab = useDashboardTab();
  const shown = inboxOn ? tab : 'overview';
  return (
    <SidebarNavGroup>
      <SidebarLink to="/dashboard" active={onDashboard && shown === 'overview'} icon={<LayoutDashboard />} label="Przegląd" onClick={() => setDashboardTab('overview')} />
      {inboxOn && <SidebarLink to="/dashboard" active={onDashboard && shown === 'inbox'} icon={<Inbox />} label="Skrzynka" onClick={() => setDashboardTab('inbox')} />}
    </SidebarNavGroup>
  );
}
