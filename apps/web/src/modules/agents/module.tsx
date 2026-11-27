import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { AgentsSection, useAgentSidebarCounts } from './Sidebar';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import './types';

export default defineWebModule({
  id: 'agents',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/agents', component: lazyRouteComponent(() => import('./AgentsPage'), 'AgentsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/new', component: lazyRouteComponent(() => import('./AgentForm'), 'AgentEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/runs/$runId', component: lazyRouteComponent(() => import('./RunPage'), 'RunPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId', component: lazyRouteComponent(() => import('./AgentPage'), 'AgentPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId/edit', component: lazyRouteComponent(() => import('./AgentForm'), 'AgentEditorPage') }),
  ],
  sidebarSections: [{ id: 'agents.list', order: 30, component: AgentsSection, filters: ['all', 'agents'] }],
  useSidebarCounts: useAgentSidebarCounts,
  settingsPanels: [{ id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel }],
  Background: AgentsRealtime,
});
