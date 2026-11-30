import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { LayoutDashboard } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DashboardViewsSection } from './Sidebar';
import { DashboardCustomizePanel } from './CustomizePanel';

/** Dashboard (PLAN §14): the start page — first nav item, also on phones. */
export default defineWebModule({
  id: 'dashboard',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/dashboard', component: lazyRouteComponent(() => import('./DashboardPage'), 'DashboardPage') })],
  navItems: [{ to: '/dashboard', label: 'Pulpit', icon: LayoutDashboard, order: 1 }],
  // PLQ-443: "Customize the dashboard": which widgets show and in what order
  rightSidebarSections: [{ id: 'dashboard.customize', nav: '/dashboard', order: 10, match: (p) => p === '/dashboard', title: 'Dostosuj pulpit', component: DashboardCustomizePanel }],
  sidebarSections: [{ id: 'dashboard.views', nav: '/dashboard', order: 10, component: DashboardViewsSection }],
});
