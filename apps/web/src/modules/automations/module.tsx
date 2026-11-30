import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Plug, Zap } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { automationsMessages } from './messages';
import { AutomationsRealtime } from './AutomationsRealtime';
import { IntegrationsPanel } from './IntegrationsPanel';
import { AutomationViewsSection, validateAutomationsSearch } from './Sidebar';

/** Automations (PLAN §9) + Settings → Integrations (GitHub, Sentry). */
export default defineWebModule({
  id: 'automations',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/automations', component: lazyRouteComponent(() => import('./AutomationsPage'), 'AutomationsPage'), validateSearch: validateAutomationsSearch }),
    createRoute({ getParentRoute: () => parent, path: '/automations/new', component: lazyRouteComponent(() => import('./AutomationEditor'), 'AutomationEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/automations/$automationId', component: lazyRouteComponent(() => import('./AutomationDetail'), 'AutomationDetailPage') }),
    createRoute({ getParentRoute: () => parent, path: '/automations/$automationId/edit', component: lazyRouteComponent(() => import('./AutomationEditor'), 'AutomationEditorPage') }),
  ],
  navItems: [
    {
      to: '/automations',
      get label() {
        return automationsMessages.t('nav');
      },
      get shortLabel() {
        return automationsMessages.t('navShort');
      },
      icon: Zap,
      order: 40,
    },
  ],
  sidebarSections: [{ id: 'automations.views', nav: '/automations', order: 10, component: AutomationViewsSection }],
  settingsPanels: [
    {
      id: 'automations-integrations',
      get label() {
        return automationsMessages.t('settingsPanel');
      },
      icon: Plug,
      order: 30,
      minRole: 'admin',
      component: IntegrationsPanel,
    },
  ],
  Background: AutomationsRealtime,
});
