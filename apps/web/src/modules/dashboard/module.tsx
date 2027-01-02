import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { House } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { dashboardMessages } from './messages';
import { fetchDashboard } from './fetch';
import { InboxBell } from './InboxBell';
import { homeMessages } from './home.messages';
import { useDashboardViews, useDecisionsWaiting } from './views';

export default defineWebModule({
  id: 'dashboard',
  provides: { fetchDashboard },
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
      useBadge: useDecisionsWaiting,
      badgeTone: 'waiting',
      badgeLabel: (count) => homeMessages.t('needs.count', { count }),
    },
  ],
  slots: {
    'shell.topbar.end': [{ id: 'dashboard.inbox-bell', order: 10, component: InboxBell }],
  },
});
