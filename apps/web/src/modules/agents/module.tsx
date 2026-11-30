import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, FolderGit2, Gauge, LayoutTemplate, OctagonPause, ShieldCheck, Sparkles, Users } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { AgentsSection, AgentViewsSection, useAgentsWaiting } from './Sidebar';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { LearningRealtime, ProposalDecisionSlot, ReplyStyleSettingsCard } from './learning';
import { ChatApprovals } from './ChatApprovals';
import { AgentAutonomyPanel, ChatLimitCards, LimitGuardRealtime, LimitNoticeActions } from './limit-guard';
import { AgentWorkBlock } from './WorkBlock';
import { ChatReviewCard, ReviewRealtime } from './review/ReviewCards';
import { ApprovalNoticeActions, ApprovalNoticeAvatar } from './notice';
import { validateNewAgentSearch } from './new-agent';
import { NewAgentDialogHost } from './NewAgentDialogHost';
import { openNewAgent } from './team-templates';
import { AgentSetupDmSlot } from './AgentSetupSlot';
import { AgentProfileSlot } from './AgentProfileSlot';
import { PermissionRulesPanel } from './permission-rules';
import { ChannelPlanFirstToggle, ChatPlanCards, PlanDecisionSlot, PlanNoticeActions, PlanRealtime } from './plan-first';
import { ChannelAutonomyOptions, ChannelAutonomySlot, ProjectAutonomySlot } from './autonomy';
import { StopRulesPanel } from './stop-rules';
import { WorktreeCleanupPanel } from './worktree-cleanup';
import './types';

export default defineWebModule({
  id: 'agents',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/agents', component: lazyRouteComponent(() => import('./AgentsPage'), 'AgentsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/new', component: lazyRouteComponent(() => import('./NewAgentPage'), 'NewAgentRoute'), validateSearch: validateNewAgentSearch }),
    createRoute({ getParentRoute: () => parent, path: '/agents/runs/$runId', component: lazyRouteComponent(() => import('./RunPage'), 'RunPage') }),
    // PLQ-430 "What Hive5 decided for you"
    createRoute({ getParentRoute: () => parent, path: '/agents/decided', component: lazyRouteComponent(() => import('./autonomy'), 'AutoDecisionsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId', component: lazyRouteComponent(() => import('./AgentPage'), 'AgentPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId/edit', component: lazyRouteComponent(() => import('./AgentForm'), 'AgentEditorPage') }),
  ],
  navItems: [{ to: '/agents', label: 'Agenci', icon: Bot, order: 15, useBadge: useAgentsWaiting }],
  sidebarSections: [
    { id: 'agents.views', nav: '/agents', order: 5, component: AgentViewsSection },
    { id: 'agents.list', nav: '/agents', order: 10, component: AgentsSection },
  ],
  settingsPanels: [
    { id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel },
    // F12 / F7: the chain brake (org default, channel overrides) and the limit pause — admins
    { id: 'agents-autonomy', label: 'Autonomia agentów', icon: Gauge, order: 15, minRole: 'admin', component: AgentAutonomyPanel },
    // PLQ-428: "Always allow…" rules: everyone sees the ones that concern them, admins all
    { id: 'agents-permission-rules', label: 'Reguły zgód', icon: ShieldCheck, order: 16, component: PermissionRulesPanel },
    // PLQ-434: always-ask commands — everyone sees them, admins add their own
    { id: 'agents-stop-rules', label: 'Reguły zatrzymania', icon: OctagonPause, order: 17, component: StopRulesPanel },
    // PLQ-437: "remove worktree after merge" (admins) and the merged PRs' worktrees waiting for a decision
    { id: 'agents-worktrees', label: 'Worktree agentów', icon: FolderGit2, order: 18, component: WorktreeCleanupPanel },
  ],
  // "Simple / Technical": how agents answer this person (F10)
  settingsCards: [{ id: 'agents.reply-style', slot: 'profile', order: 500, component: ReplyStyleSettingsCard }],
  paletteCommands: [
    { id: 'agents.new', label: 'Nowy agent', group: 'Agenci', icon: Bot, keywords: ['agent', 'utwórz', 'dodaj', 'new agent', 'od zera'], run: () => openNewAgent() },
    { id: 'agents.new-from-template', label: 'Nowy agent z szablonu', group: 'Agenci', icon: LayoutTemplate, keywords: ['agent', 'szablon', 'template', 'marketplace'], run: () => openNewAgent() },
    { id: 'agents.decided', label: 'Co Hive5 zdecydował za Ciebie', group: 'Agenci', icon: Gauge, keywords: ['autonomia', 'decyzje', 'zgody', 'auto', 'full', 'dziennik'], to: '/agents/decided' },
    { id: 'agents.new-team', label: 'Nowy zespół agentów', group: 'Agenci', icon: Users, keywords: ['zespół', 'team', 'szablon', 'produktowy'], run: () => openNewAgent({ team: 'product' }) },
  ],
  // idea W1: "N steps · tools · time" under an agent's reply in chat
  slots: {
    'chat.agent-reply': [
      { id: 'agents.work-block', order: 10, component: AgentWorkBlock },
      // PLQ-429: the result version of this turn: "Open review" on the run page
      { id: 'agents.result-review', order: 20, component: ChatReviewCard },
    ],
    // idea F2: approval cards right in the chat conversation where the agent works
    'chat.message.after': [
      { id: 'agents.approvals', order: 10, component: ChatApprovals },
      // F7 / F12: "Paused at 95% of the limit" and "Agents have been talking to each other for N steps"
      { id: 'agents.limit-guard', order: 20, component: ChatLimitCards },
      // PLQ-433: "Plan first": the plan card waits for the person under the agent's reply
      { id: 'agents.plan', order: 15, component: ChatPlanCards },
    ],
    // U6: what is left to set up, pinned at the top of a new agent's DM
    'chat.dm.top': [{ id: 'agents.setup', order: 10, component: AgentSetupDmSlot }],
    // PLQ-463: the agent page's "Agent profile" block where a name opens a profile in place (chat's right sidebar)
    'profile.agent': [{ id: 'agents.profile', order: 10, component: AgentProfileSlot }],
    // PLQ-430: the autonomy level of a channel (chip in the header) and of a project (Settings → Projekty)
    // PLQ-433: the conversation's "Plan first" default, next to its autonomy level
    'channel.header': [
      { id: 'agents.plan-first', order: 85, component: ChannelPlanFirstToggle },
      { id: 'agents.autonomy', order: 90, component: ChannelAutonomySlot },
    ],
    // PLQ-464: the same level with its picker in the channel's options (right sidebar)
    'channel.options': [{ id: 'agents.autonomy', order: 10, component: ChannelAutonomyOptions }],
    'project.settings': [{ id: 'agents.autonomy', order: 10, component: ProjectAutonomySlot }],
    // F8: the diff of an agent's instruction proposal in Skrzynka
    // PLQ-438: a "Plan first" plan, decided in place (approve / revise / reject)
    'dashboard.decision': [
      { id: 'agents.instructions-proposal', order: 10, component: ProposalDecisionSlot },
      { id: 'agents.plan', order: 20, component: PlanDecisionSlot },
    ],
    // idea U4: approve / reject an agent's request right in the Notice Island
    'notice.avatar': [{ id: 'agents.approval', order: 20, component: ApprovalNoticeAvatar }],
    'notice.actions': [
      { id: 'agents.approval', order: 20, component: ApprovalNoticeActions },
      // F7 / F12: the pause and chain brake cards wait on a person — decide them in the island
      { id: 'agents.limit-guard', order: 25, component: LimitNoticeActions },
      { id: 'agents.plan', order: 22, component: PlanNoticeActions },
    ],
  },
  Background: function AgentsBackground() {
    return (
      <>
        <AgentsRealtime />
        <LearningRealtime />
        <LimitGuardRealtime />
        <ReviewRealtime />
        <PlanRealtime />
        <NewAgentDialogHost />
      </>
    );
  },
});
