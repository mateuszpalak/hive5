import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, LayoutTemplate, Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { AgentsSection, useAgentSidebarCounts } from './Sidebar';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { validateNewAgentSearch } from './new-agent';
import './types';

export default defineWebModule({
  id: 'agents',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/agents', component: lazyRouteComponent(() => import('./AgentsPage'), 'AgentsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/new', component: lazyRouteComponent(() => import('./NewAgentPage'), 'NewAgentPage'), validateSearch: validateNewAgentSearch }),
    createRoute({ getParentRoute: () => parent, path: '/agents/runs/$runId', component: lazyRouteComponent(() => import('./RunPage'), 'RunPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId', component: lazyRouteComponent(() => import('./AgentPage'), 'AgentPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId/edit', component: lazyRouteComponent(() => import('./AgentForm'), 'AgentEditorPage') }),
  ],
  sidebarSections: [{ id: 'agents.list', order: 30, component: AgentsSection, filters: ['all', 'agents'] }],
  useSidebarCounts: useAgentSidebarCounts,
  settingsPanels: [{ id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel }],
  paletteCommands: [
    { id: 'agents.new', label: 'Nowy agent', group: 'Agenci', icon: Bot, keywords: ['agent', 'utwórz', 'dodaj', 'new agent'], to: '/agents/new' },
    { id: 'agents.new-from-template', label: 'Nowy agent z szablonu', group: 'Agenci', icon: LayoutTemplate, keywords: ['agent', 'szablon', 'template', 'marketplace'], to: '/agents/new?start=template' },
  ],
  Background: AgentsRealtime,
});
