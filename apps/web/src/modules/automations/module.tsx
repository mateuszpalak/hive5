import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { settingsPanelMessages } from './settings-panel.messages';
import { Zap } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useIntegrationsValue, usePrFixValue } from './settings-values';
import { automationsMessages } from './messages';
import { AutomationsRealtime } from './AutomationsRealtime';
import { IntegrationsPanel } from './IntegrationsPanel';
import { IntegrationView } from './IntegrationView';
import { RunPrFixes, TaskPrFixes } from './pr-fix/PrFixCard';
import { prFixMessages } from './pr-fix/pr-fix.messages';
import { PrFixPanel } from './pr-fix/PrFixPanel';
import { PrFixSwitch } from './pr-fix/PrFixSwitch';
import { NewAutomationHost } from './NewAutomationHost';
import { AutomationsPanelBlock, NewAutomationAction } from './panel';
import { useAutomationsViews, validateAutomationsSearch } from './views';

export default defineWebModule({
  id: 'automations',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/automations', component: lazyRouteComponent(() => import('./AutomationsPage'), 'AutomationsPage'), validateSearch: validateAutomationsSearch }),
    createRoute({ getParentRoute: () => parent, path: '/automations/new', component: lazyRouteComponent(() => import('./NewAutomationRoute'), 'NewAutomationRoute') }),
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
      menuPlacement: 'more',
    },
  ],
  sidebarSections: [{ id: 'automations.list', nav: '/automations', order: 10, component: AutomationsPanelBlock, show: 'detail' }],
  settingsSections: [
    {
      id: 'automations-integrations',
      get label() {
        return automationsMessages.t('settingsPanel');
      },
      get hint() {
        return settingsPanelMessages.t('hint');
      },
      order: 30,
      panel: 'integrations',
      scope: 'org',
      keywords: ['github', 'sentry', 'webhook', 'integracja', 'integration'],
      minRole: 'admin',
      component: IntegrationsPanel,
      useValue: useIntegrationsValue,
      subview: { param: 'integration', component: IntegrationView },
    },
    {
      id: 'automations-pr-fixes',
      get label() {
        return prFixMessages.t('panel');
      },
      get hint() {
        return prFixMessages.t('panelHint');
      },
      order: 14,
      panel: 'agent-work',
      scope: 'personal',
      keywords: ['github', 'pull request', 'ci', 'review', 'konflikt', 'conflict', 'testy', 'checks'],
      component: PrFixPanel,
      useValue: usePrFixValue,
    },
  ],
  slots: {
    'project.settings': [{ id: 'automations.pr-fix', order: 50, component: PrFixSwitch }],
    'task.panel': [{ id: 'automations.pr-fix', order: 20, component: TaskPrFixes }],
    'run.panel': [{ id: 'automations.pr-fix', order: 10, component: RunPrFixes }],
  },
  Background: function AutomationsBackground() {
    return (
      <>
        <AutomationsRealtime />
        <NewAutomationHost />
      </>
    );
  },
});
