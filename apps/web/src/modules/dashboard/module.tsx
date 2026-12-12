import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { LayoutDashboard } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { dashboardMessages } from './messages';
import { fetchDashboard } from './fetch';
import { InboxBell } from './InboxBell';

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
      icon: LayoutDashboard,
      order: 1,
    },
  ],
  slots: {
    'shell.topbar.end': [{ id: 'dashboard.inbox-bell', order: 10, component: InboxBell }],
  },
});
