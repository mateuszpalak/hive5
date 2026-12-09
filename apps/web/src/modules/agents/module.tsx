import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Bot, FolderGit2, Gauge, Globe, Hourglass, LayoutTemplate, OctagonPause, ShieldCheck, SlidersHorizontal, Sparkles, Users } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useAgentsWaiting } from './tabs';
import { AgentsRealtime } from './Realtime';
import { AiAccountsPanel } from './AiAccountsPanel';
import { OnboardingAiStep } from './OnboardingAiStep';
import { LearningRealtime, ProposalDecisionSlot, ReplyStyleSettingsCard } from './learning';
import { ChatApprovals } from './ChatApprovals';
import { AgentAutonomyPanel, CHAIN_BRAKE_TAB, ChainBrakePanel, ChatLimitCards, LimitGuardRealtime, LimitNoticeActions } from './limit-guard';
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
import { ComposerContextRow } from './composer-context';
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
    // PLQ-430 "What Hive5 decided for you"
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
  // D80: what works on each of my devices right now (runs and other tools' sessions, with their worktree)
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
    // PLQ-617 (D67 b1 c1): the person's default "End by itself / Wait for me" and resume window
    {
      id: 'agents-run-end',
      get label() {
        return continueMessages.t('settings.panel');
      },
      icon: Hourglass,
      order: 12,
      component: RunEndPanel,
    },
    // PLQ-430: the org autonomy level: admins (PLQ-601: the chain brake has its own tab)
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
    // F12 / F7: the chain brake (org default, channel exceptions) and the limit pause note: admins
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
    // PLQ-555 (D53): the egress allowlist of agent runs (org list, project overrides): admins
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
    // PLQ-428: "Always allow…" rules: everyone sees the ones that concern them, admins all
    {
      id: 'agents-permission-rules',
      get label() {
        return t('settings.permissionRules');
      },
      icon: ShieldCheck,
      order: 16,
      component: PermissionRulesPanel,
    },
    // PLQ-434: always-ask commands: everyone sees them, admins add their own
    {
      id: 'agents-stop-rules',
      get label() {
        return t('settings.stopRules');
      },
      icon: OctagonPause,
      order: 17,
      component: StopRulesPanel,
    },
    // PLQ-437: "remove worktree after merge" (admins) and the merged PRs' worktrees waiting for a decision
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
  // "Simple / Technical": how agents answer this person (F10)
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
  // PLQ-635: the server mode, sandbox warning, agent list and "New agent" for the shell and other modules
  provides: agentsProvides,
  onboardingFacts: agentsOnboardingFacts,
  slots: {
    // PLQ-575 (D60 h2): admins see the transitional server mode strip above the content
    'shell.banner': [{ id: 'agents.server-mode', order: 10, component: ServerModeBanner }],
    // D76: the onboarding's "Connect your Claude account" step
    'onboarding.ai': [{ id: 'agents.onboarding-ai', order: 10, component: OnboardingAiStep }],
    // idea W1: "N steps · tools · time" under an agent's reply in chat
    'chat.agent-reply': [
      { id: 'agents.work-block', order: 10, component: AgentWorkBlock },
      // PLQ-429: the result version of this turn: "Open review" on the run page
      { id: 'agents.result-review', order: 20, component: ChatReviewCard },
      // PLQ-542 (D52): a code review reply: reviewer and author models, findings count, "Open the findings"
      { id: 'agents.code-review', order: 30, component: ChatCodeReviewCard },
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
    // PLQ-463: the agent page's "Agent profile" block where a name opens a profile in place (the chat's profile dialog, D61)
    'profile.agent': [{ id: 'agents.profile', order: 10, component: AgentProfileSlot }],
    // D82: "Plan" for the next message, the autonomy level of the conversation (PLQ-430) and the model, in the composer bar
    'chat.composer.tools': [{ id: 'agents.composer', order: 10, component: ComposerAgentTools }],
    // D83: where the agents work (project, repository, my device), above the field
    'chat.composer.context': [{ id: 'agents.composer-context', order: 10, component: ComposerContextRow }],
    // D82: the channel's "Always plan first" default (PLQ-433), in its settings dialog
    'channel.options': [{ id: 'agents.plan-first', order: 10, component: ChannelPlanFirstOption }],
    // PLQ-602: the project's network override and stop rules, read only (edited in their Settings tabs)
    'project.settings': [
      { id: 'agents.autonomy', order: 10, component: ProjectAutonomySlot },
      { id: 'agents.network', order: 20, component: ProjectNetworkSummary },
      { id: 'agents.stop-rules', order: 30, component: ProjectStopRulesSummary },
    ],
    // F8: the diff of an agent's instruction proposal in Skrzynka
    // PLQ-438: a "Plan first" plan, decided in place (approve / revise / reject)
    'dashboard.decision': [
      { id: 'agents.instructions-proposal', order: 10, component: ProposalDecisionSlot },
      { id: 'agents.plan', order: 20, component: PlanDecisionSlot },
      // PLQ-561 (D57): the agent decisions of a "Decide and report" flow: keep or change each one
      { id: 'agents.agent-decisions', order: 30, component: AgentDecisionsSlot },
    ],
    // PLQ-561 part 6 (D57): "Agent decisions" on a workflow run page
    'workflow.run.decisions': [{ id: 'agents.workflow-run-decisions', order: 10, component: WorkflowRunDecisionsSlot }],
    // idea U4: approve / reject an agent's request right in the Notice Island
    'notice.avatar': [{ id: 'agents.approval', order: 20, component: ApprovalNoticeAvatar }],
    'notice.actions': [
      { id: 'agents.approval', order: 20, component: ApprovalNoticeActions },
      // F7 / F12: the pause and chain brake cards wait on a person; decide them in the island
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
