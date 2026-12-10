import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, FolderGit2, Gauge, Globe, Hourglass, LayoutTemplate, OctagonPause, ShieldCheck, SlidersHorizontal, Sparkles, Users } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useAgentsWaiting } from './tabs';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { OnboardingAiStep } from './OnboardingAiStep';
import { LearningRealtime, ProposalDecisionSlot, ReplyStyleSettingsCard } from './learning';
import { ChatApprovals } from './ChatApprovals';
import { LimitGuardRealtime } from './limit-guard';
import { ChatLimitCards, LimitNoticeActions } from './limit-cards';
import { AgentAutonomyPanel, CHAIN_BRAKE_TAB, ChainBrakePanel } from './chain-brake-settings';
import { AgentWorkBlock } from './WorkBlock';
import { ChatReviewCard, ReviewRealtime } from './review/ReviewCards';
import { ChatCodeReviewCard } from './review/CodeReview';
import { ApprovalNoticeActions, ApprovalNoticeAvatar } from './notice';
import { validateNewAgentSearch } from './new-agent';
import { NewAgentDialogHost } from './NewAgentDialogHost';
import { openNewAgent } from './team-templates';
import { AgentSetupDmSlot } from './AgentSetupSlot';
import { AgentProfileSlot } from './AgentProfileSlot';
import { PermissionRulesPanel } from './permission-rules';
import { ComposerAgentTools } from './composer-tools';
import { ChannelPlanFirstOption, ChatPlanCards, PlanDecisionSlot, PlanNoticeActions, PlanRealtime } from './plan-first';
import { ProjectAutonomySlot } from './autonomy';
import { ProjectStopRulesSummary, StopRulesPanel } from './stop-rules';
import { AgentDecisionsSlot, DecisionsRealtime, WorkflowRunDecisionsSlot } from './agent-decisions';
import { WorktreeCleanupPanel } from './worktree-cleanup';
import { AgentNetworkPanel, ProjectNetworkSummary } from './egress';
import { egressMessages } from './egress.messages';
import './types';
import { agentsMessages } from './messages';
import { continueMessages } from './continue.messages';
import { RunEndPanel } from './RunEndPanel';
import { AgentSessionsSection } from './SessionsSidebar';
import { ServerModeBanner } from './ServerSandbox';
import { agentsOnboardingFacts, agentsProvides } from './provides';

const { t } = agentsMessages;

export default defineWebModule({
  id: 'agents',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/agents', component: lazyRouteComponent(() => import('./AgentsPage'), 'AgentsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/new', component: lazyRouteComponent(() => import('./NewAgentPage'), 'NewAgentRoute'), validateSearch: validateNewAgentSearch }),
    createRoute({ getParentRoute: () => parent, path: '/agents/runs/$runId', component: lazyRouteComponent(() => import('./RunPage'), 'RunPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/decided', component: lazyRouteComponent(() => import('./autonomy'), 'AutoDecisionsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId', component: lazyRouteComponent(() => import('./AgentPage'), 'AgentPage') }),
    createRoute({ getParentRoute: () => parent, path: '/agents/$agentId/edit', component: lazyRouteComponent(() => import('./AgentForm'), 'AgentEditorPage') }),
  ],
  navItems: [
    {
      to: '/agents',
      get label() {
        return t('nav');
      },
      icon: Bot,
      order: 15,
      useBadge: useAgentsWaiting,
    },
  ],
  sidebarSections: [{ id: 'agents.sessions', nav: '/agents', order: 10, component: AgentSessionsSection }],
  settingsPanels: [
    {
      id: 'ai-accounts',
      get label() {
        return t('settings.aiAccounts');
      },
      icon: Sparkles,
      order: 10,
      component: AiAccountsPanel,
    },
    {
      id: 'agents-run-end',
      get label() {
        return continueMessages.t('settings.panel');
      },
      icon: Hourglass,
      order: 12,
      component: RunEndPanel,
    },
    {
      id: 'agents-autonomy',
      get label() {
        return t('settings.autonomy');
      },
      icon: SlidersHorizontal,
      order: 15,
      minRole: 'admin',
      component: AgentAutonomyPanel,
    },
    {
      id: CHAIN_BRAKE_TAB,
      get label() {
        return t('settings.chainBrake');
      },
      icon: Gauge,
      order: 15,
      minRole: 'admin',
      component: ChainBrakePanel,
    },
    {
      id: 'agents-network',
      get label() {
        return egressMessages.t('panel');
      },
      icon: Globe,
      order: 15.5,
      minRole: 'admin',
      component: AgentNetworkPanel,
    },
    {
      id: 'agents-permission-rules',
      get label() {
        return t('settings.permissionRules');
      },
      icon: ShieldCheck,
      order: 16,
      component: PermissionRulesPanel,
    },
    {
      id: 'agents-stop-rules',
      get label() {
        return t('settings.stopRules');
      },
      icon: OctagonPause,
      order: 17,
      component: StopRulesPanel,
    },
    {
      id: 'agents-worktrees',
      get label() {
        return t('settings.worktrees');
      },
      icon: FolderGit2,
      order: 18,
      component: WorktreeCleanupPanel,
    },
  ],
  settingsCards: [{ id: 'agents.reply-style', slot: 'profile', order: 500, component: ReplyStyleSettingsCard }],
  paletteCommands: [
    {
      id: 'agents.new',
      get label() {
        return t('palette.new');
      },
      get group() {
        return t('palette.group');
      },
      icon: Bot,
      get keywords() {
        return ['agent', 'new agent', t('palette.newKeywords')];
      },
      run: () => openNewAgent(),
    },
    {
      id: 'agents.new-from-template',
      get label() {
        return t('palette.newFromTemplate');
      },
      get group() {
        return t('palette.group');
      },
      icon: LayoutTemplate,
      get keywords() {
        return ['agent', 'template', 'marketplace', t('palette.templateKeywords')];
      },
      run: () => openNewAgent(),
    },
    {
      id: 'agents.decided',
      get label() {
        return t('palette.decided');
      },
      get group() {
        return t('palette.group');
      },
      icon: Gauge,
      get keywords() {
        return ['auto', 'full', t('palette.decidedKeywords')];
      },
      to: '/agents/decided',
    },
    {
      id: 'agents.new-team',
      get label() {
        return t('palette.newTeam');
      },
      get group() {
        return t('palette.group');
      },
      icon: Users,
      get keywords() {
        return ['team', t('palette.newTeamKeywords')];
      },
      run: () => openNewAgent({ team: 'product' }),
    },
  ],
  provides: agentsProvides,
  onboardingFacts: agentsOnboardingFacts,
  slots: {
    'shell.banner': [{ id: 'agents.server-mode', order: 10, component: ServerModeBanner }],
    'onboarding.ai': [{ id: 'agents.onboarding-ai', order: 10, component: OnboardingAiStep }],
    'chat.agent-reply': [
      { id: 'agents.work-block', order: 10, component: AgentWorkBlock },
      { id: 'agents.result-review', order: 20, component: ChatReviewCard },
      { id: 'agents.code-review', order: 30, component: ChatCodeReviewCard },
    ],
    'chat.message.after': [
      { id: 'agents.approvals', order: 10, component: ChatApprovals },
      { id: 'agents.limit-guard', order: 20, component: ChatLimitCards },
      { id: 'agents.plan', order: 15, component: ChatPlanCards },
    ],
    'chat.dm.top': [{ id: 'agents.setup', order: 10, component: AgentSetupDmSlot }],
    'profile.agent': [{ id: 'agents.profile', order: 10, component: AgentProfileSlot }],
    'chat.composer.tools': [{ id: 'agents.composer', order: 10, component: ComposerAgentTools }],
    'channel.options': [{ id: 'agents.plan-first', order: 10, component: ChannelPlanFirstOption }],
    'project.settings': [
      { id: 'agents.autonomy', order: 10, component: ProjectAutonomySlot },
      { id: 'agents.network', order: 20, component: ProjectNetworkSummary },
      { id: 'agents.stop-rules', order: 30, component: ProjectStopRulesSummary },
    ],
    'dashboard.decision': [
      { id: 'agents.instructions-proposal', order: 10, component: ProposalDecisionSlot },
      { id: 'agents.plan', order: 20, component: PlanDecisionSlot },
      { id: 'agents.agent-decisions', order: 30, component: AgentDecisionsSlot },
    ],
    'workflow.run.decisions': [{ id: 'agents.workflow-run-decisions', order: 10, component: WorkflowRunDecisionsSlot }],
    'notice.avatar': [{ id: 'agents.approval', order: 20, component: ApprovalNoticeAvatar }],
    'notice.actions': [
      { id: 'agents.approval', order: 20, component: ApprovalNoticeActions },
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
        <DecisionsRealtime />
        <NewAgentDialogHost />
      </>
    );
  },
});
