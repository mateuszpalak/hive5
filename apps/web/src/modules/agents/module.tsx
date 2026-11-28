import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, Gauge, LayoutTemplate, Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { AgentsSection, useAgentsWaiting } from './Sidebar';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { LearningRealtime, ProposalDecisionSlot, ReplyStyleSettingsCard } from './learning';
import { ChatApprovals } from './ChatApprovals';
import { AgentAutonomyPanel, ChatLimitCards, LimitGuardRealtime } from './limit-guard';
import { AgentWorkBlock } from './WorkBlock';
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
  settingsPanels: [
    { id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel },
    // F12 / F7: the chain brake (org default, channel overrides) and the limit pause — admins
    { id: 'agents-autonomy', label: 'Autonomia agentów', icon: Gauge, order: 15, minRole: 'admin', component: AgentAutonomyPanel },
  ],
  // „Prosto / Technicznie” — how agents answer this person (F10)
  settingsCards: [{ id: 'agents.reply-style', slot: 'profile', order: 500, component: ReplyStyleSettingsCard }],
  paletteCommands: [
    { id: 'agents.new', label: 'Nowy agent', group: 'Agenci', icon: Bot, keywords: ['agent', 'utwórz', 'dodaj', 'new agent'], to: '/agents/new' },
    { id: 'agents.new-from-template', label: 'Nowy agent z szablonu', group: 'Agenci', icon: LayoutTemplate, keywords: ['agent', 'szablon', 'template', 'marketplace'], to: '/agents/new?start=template' },
  ],
  // idea W1: „N kroków · narzędzia · czas” under an agent's reply in chat
  slots: {
    'chat.agent-reply': [{ id: 'agents.work-block', order: 10, component: AgentWorkBlock }],
    // idea F2: approval cards right in the chat conversation where the agent works
    'chat.message.after': [
      { id: 'agents.approvals', order: 10, component: ChatApprovals },
      // F7 / F12: „Wstrzymano przy 95% limitu” and „Agenci rozmawiają ze sobą od N kroków”
      { id: 'agents.limit-guard', order: 20, component: ChatLimitCards },
    ],
    // F8: the diff of an agent's instruction proposal in Skrzynka
    'dashboard.decision': [{ id: 'agents.instructions-proposal', order: 10, component: ProposalDecisionSlot }],
  },
  Background: function AgentsBackground() {
    return (
      <>
        <AgentsRealtime />
        <LearningRealtime />
        <LimitGuardRealtime />
      </>
    );
  },
});
