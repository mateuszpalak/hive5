import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, LayoutTemplate, Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { AgentsSection, useAgentsWaiting } from './Sidebar';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { LearningRealtime, ProposalDecisionSlot, ReplyStyleSettingsCard } from './learning';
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
  navItems: [{ to: '/agents', label: 'Agenci', icon: Bot, order: 15, useBadge: useAgentsWaiting }],
  sidebarSections: [{ id: 'agents.list', nav: '/agents', order: 10, component: AgentsSection }],
  settingsPanels: [{ id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel }],
  // „Prosto / Technicznie” — how agents answer this person (F10)
  settingsCards: [{ id: 'agents.reply-style', slot: 'profile', order: 500, component: ReplyStyleSettingsCard }],
  // the diff of an agent's instruction proposal in Skrzynka (F8)
  slots: { 'dashboard.decision': [{ id: 'agents.instructions-proposal', order: 10, component: ProposalDecisionSlot }] },
  paletteCommands: [
    { id: 'agents.new', label: 'Nowy agent', group: 'Agenci', icon: Bot, keywords: ['agent', 'utwórz', 'dodaj', 'new agent'], to: '/agents/new' },
    { id: 'agents.new-from-template', label: 'Nowy agent z szablonu', group: 'Agenci', icon: LayoutTemplate, keywords: ['agent', 'szablon', 'template', 'marketplace'], to: '/agents/new?start=template' },
  ],
  Background: function AgentsBackground() {
    return (
      <>
        <AgentsRealtime />
        <LearningRealtime />
      </>
    );
  },
});
