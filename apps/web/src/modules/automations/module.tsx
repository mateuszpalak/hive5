import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { settingsPanelMessages } from './settings-panel.messages';
import { Plug, Zap } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { automationsMessages } from './messages';
import { AutomationsRealtime } from './AutomationsRealtime';
import { IntegrationsPanel } from './IntegrationsPanel';
import { AutomationsPanelBlock, NewAutomationAction } from './panel';
import { useAutomationsViews, validateAutomationsSearch } from './views';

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
      useViews: useAutomationsViews,
      panelAction: NewAutomationAction,
      pageHasPanelAction: true,
    },
  ],
  sidebarSections: [{ id: 'automations.templates', nav: '/automations', order: 10, component: AutomationsPanelBlock }],
  settingsPanels: [
    {
      id: 'automations-integrations',
      get label() {
        return automationsMessages.t('settingsPanel');
      },
      get hint() {
        return settingsPanelMessages.t('hint');
      },
      icon: Plug,
      order: 30,
      group: 'connections',
      scope: 'org',
      keywords: ['github', 'sentry', 'webhook', 'integracja', 'integration'],
      minRole: 'admin',
      component: IntegrationsPanel,
    },
  ],
  Background: AutomationsRealtime,
});
