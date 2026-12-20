import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { House } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { dashboardMessages } from './messages';
import { fetchDashboard } from './fetch';
import { InboxBell } from './InboxBell';
import { LiveSidebarBlock } from './LiveSidebarBlock';
import { useDashboardViews } from './views';
import { WatchPublisher } from './WatchPublisher';

export default defineWebModule({
  id: 'dashboard',
  provides: { fetchDashboard },
  Background: WatchPublisher,
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/dashboard', component: lazyRouteComponent(() => import('./DashboardPage'), 'DashboardPage') })],
  navItems: [
    {
      to: '/dashboard',
      get label() {
        return dashboardMessages.t('nav');
      },
      icon: House,
      order: 1,
      useViews: useDashboardViews,
    },
  ],
  sidebarSections: [{ id: 'dashboard.home.live', nav: '/dashboard', order: 10, component: LiveSidebarBlock }],
  slots: {
    'shell.topbar.end': [{ id: 'dashboard.inbox-bell', order: 10, component: InboxBell }],
  },
});
