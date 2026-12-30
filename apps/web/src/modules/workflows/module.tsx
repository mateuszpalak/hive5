import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { settingsPanelMessages } from './settings-panel.messages';
import { Workflow } from 'lucide-react';
import { defineWebModule, type NavView } from '@/shell';
import { useGateRulesValue } from './settings-values';
import { usePendingApprovals, useWorkflows, useWorkflowsRealtime } from './api';
import { ChatGateCard } from './ChatGateCard';
import { GateRulesSettings, ProjectGateRulesSummary } from './GateRulesSettings';
import { workflowsMessages } from './messages';
import { resultsMessages } from './results.messages';
import { workflowsPaletteSources } from './palette';
import { ReviewEvidence } from './evidence/ReviewEvidence';
import { NewWorkflowAction, WorkflowsPanelBlock } from './panel';
import { workflowsPanelMessages } from './panel.messages';
import { DeployRegressionDetailsSlot, TaskDeployChecks } from './deploy-check/DeployChecks';
import { ProjectDeployCheck } from './deploy-check/DeployCheckSettings';
import { WorkflowDecisionDetailsSlot } from './needs/DecisionDetails';
import { TaskPullRequests } from './pull-request/PullRequests';
import { PayerBlockedDecisionSlot } from './run/PayerBlocked';
import { useStreamsRealtime } from './streams/api';
import { streamsMessages } from './streams/messages';
import { useTaskStagesRealtime } from './task/api';
import { TaskProgressTop } from './task/TaskProgressTop';
import { TaskResult } from './task/TaskResult';
import { TaskStageBar } from './task/StageBar';
import { TaskStageChip } from './task/StageChip';
import { TaskGateRules } from './TaskGateRules';
import { validateWorkflowsSearch, WorkflowsPage } from './WorkflowsPage';

function WorkflowsRealtime() {
  useWorkflowsRealtime();
  useStreamsRealtime();
  useTaskStagesRealtime();
  return null;
}

function usePendingApprovalsBadge(): number {
  return usePendingApprovals().data?.length ?? 0;
}

function useWorkflowsViews(): NavView[] {
  const pending = usePendingApprovalsBadge();
  const workflows = useWorkflows().data;
  const { t } = workflowsMessages;
  const active = workflows?.reduce((sum, w) => sum + w.stats.active, 0) ?? 0;
  return [
    { id: 'workflows', label: t('definitions'), to: '/workflows', ...(workflows ? { count: workflows.length } : {}) },
    { id: 'runs', label: t('runs'), to: '/workflows', search: { tab: 'runs' }, match: ['/workflows/runs'], ...(active ? { note: t('activeCount', { count: active }) } : {}) },
    { id: 'streams', label: streamsMessages.t('tab'), to: '/workflows', search: { tab: 'streams' }, match: ['/workflows/streams'] },
    { id: 'approvals', label: t('toApprove'), to: '/workflows', search: { tab: 'approvals' }, count: pending, countLabel: workflowsPanelMessages.t('gatesWaiting', { count: pending }), waiting: true },
    { id: 'results', label: resultsMessages.t('tab'), to: '/workflows', search: { tab: 'results' } },
  ];
}

export default defineWebModule({
  id: 'workflows',
  paletteSources: workflowsPaletteSources,
  slots: {
    'agents.review.evidence': [{ id: 'workflows.evidence', order: 10, component: ReviewEvidence }],
    'task.top': [{ id: 'workflows.progress', order: 10, component: TaskProgressTop }],
    'task.card': [{ id: 'workflows.stage', order: 10, component: TaskStageChip }],
    'task.card.edge': [{ id: 'workflows.stages', order: 10, component: TaskStageBar }],
    'task.panel': [
      { id: 'workflows.result', order: 4, component: TaskResult },
      { id: 'workflows.pull-requests', order: 5, component: TaskPullRequests },
      { id: 'workflows.deploy-checks', order: 6, component: TaskDeployChecks },
      { id: 'workflows.gate-rules', order: 10, component: TaskGateRules },
    ],
    'chat.message.after': [{ id: 'workflows.gate-summary', order: 20, component: ChatGateCard }],
    'dashboard.decision': [{ id: 'workflows.payer-blocked', order: 20, component: PayerBlockedDecisionSlot }],
    'dashboard.decision.details': [
      { id: 'workflows.decision-details', order: 10, component: WorkflowDecisionDetailsSlot },
      { id: 'workflows.deploy-check-details', order: 11, component: DeployRegressionDetailsSlot },
    ],
    'project.settings': [{ id: 'workflows.gate-rules', order: 40, component: ProjectGateRulesSummary }],
    'project.settings.integrations': [{ id: 'workflows.deploy-check', order: 42, component: ProjectDeployCheck }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/workflows', component: WorkflowsPage, validateSearch: validateWorkflowsSearch }),
    createRoute({
      getParentRoute: () => parent,
      path: '/workflows/runs/$runId',
      component: lazyRouteComponent(() => import('./RunPage'), 'RunPage'),
      validateSearch: (search: Record<string, unknown>): { gate?: string; view?: 'diagram' } => ({
        ...(typeof search['gate'] === 'string' ? { gate: search['gate'] } : {}),
        ...(search['view'] === 'diagram' ? { view: 'diagram' as const } : {}),
      }),
    }),
    createRoute({ getParentRoute: () => parent, path: '/workflows/streams/$streamId', component: lazyRouteComponent(() => import('./streams/StreamPage'), 'StreamPage') }),
    createRoute({ getParentRoute: () => parent, path: '/workflows/draft', component: lazyRouteComponent(() => import('./WorkflowEditor'), 'WorkflowDraftPage') }),
    createRoute({
      getParentRoute: () => parent,
      path: '/workflows/$workflowId',
      component: lazyRouteComponent(() => import('./WorkflowEditor'), 'WorkflowEditorPage'),
      validateSearch: (search: Record<string, unknown>) => {
        const launch = search['launch'];
        return {
          ...(launch === true || launch === 'true' || launch === '1' || launch === 1 ? { launch: true } : {}),
          ...(typeof search['taskId'] === 'string' ? { taskId: search['taskId'] } : {}),
        };
      },
    }),
  ],
  navItems: [
    {
      to: '/workflows',
      get label() {
        return workflowsMessages.t('nav');
      },
      icon: Workflow,
      order: 30,
      useBadge: usePendingApprovalsBadge,
      badgeTone: 'waiting',
      badgeLabel: (count) => workflowsPanelMessages.t('gatesWaiting', { count }),
      useViews: useWorkflowsViews,
      panelAction: NewWorkflowAction,
      pageHasPanelAction: true,
    },
  ],
  sidebarSections: [{ id: 'workflows.panel', nav: '/workflows', order: 10, component: WorkflowsPanelBlock }],
  settingsSections: [
    {
      id: 'workflows-gate-rules',
      get label() {
        return workflowsMessages.t('settingsPanel');
      },
      get hint() {
        return settingsPanelMessages.t('hint');
      },
      order: 35,
      panel: 'workflows-gate-rules',
      scope: 'org',
      keywords: ['bramka', 'gate', 'zatwierdzenie', 'approval', 'workflow'],
      minRole: 'admin',
      component: GateRulesSettings,
      useValue: useGateRulesValue,
    },
  ],
  Background: WorkflowsRealtime,
});
