import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { ShieldCheck, Workflow } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { usePendingApprovals, useWorkflowsRealtime } from './api';
import { ChatGateCard } from './ChatGateCard';
import { GateRulesSettings, ProjectGateRulesSummary } from './GateRulesSettings';
import { workflowsMessages } from './messages';
import { workflowsPaletteSources } from './palette';
import { TaskGateRules } from './TaskGateRules';
import { validateWorkflowsSearch, WorkflowsPage } from './WorkflowsPage';

function WorkflowsRealtime() {
  useWorkflowsRealtime();
  return null;
}

/** Nav badge: approvals waiting for me. */
function usePendingApprovalsBadge(): number {
  return usePendingApprovals().data?.length ?? 0;
}

/** Workflows with approval gates (PLAN §8). Editor and live run view are lazy (React Flow). */
export default defineWebModule({
  id: 'workflows',
  // PLQ-635: this module's items of the ⌘K palette
  paletteSources: workflowsPaletteSources,
  slots: {
    'task.panel': [{ id: 'workflows.gate-rules', order: 10, component: TaskGateRules }],
    // a gate posted into the chat: summary + "Open and decide" (decided on the run page)
    'chat.message.after': [{ id: 'workflows.gate-summary', order: 20, component: ChatGateCard }],
    // PLQ-602: the project's extra gate rules, read only, in the project dialog (edited in Settings → Gate rules)
    'project.settings': [{ id: 'workflows.gate-rules', order: 40, component: ProjectGateRulesSummary }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/workflows', component: WorkflowsPage, validateSearch: validateWorkflowsSearch }),
    createRoute({
      getParentRoute: () => parent,
      path: '/workflows/runs/$runId',
      component: lazyRouteComponent(() => import('./RunPage'), 'RunPage'),
      // ?gate=<nodeId> opens the run with that gate's decision card (from "To approve")
      validateSearch: (search: Record<string, unknown>): { gate?: string } => (typeof search['gate'] === 'string' ? { gate: search['gate'] } : {}),
    }),
    // PLQ-528: an unsaved draft from "Describe workflow" (before `$workflowId`: a static path wins)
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
    },
  ],
  // v3 (PLAN §15.1 p.12): org / project defaults of the gate rules card
  settingsPanels: [
    {
      id: 'workflows-gate-rules',
      get label() {
        return workflowsMessages.t('settingsPanel');
      },
      icon: ShieldCheck,
      order: 35,
      minRole: 'admin',
      component: GateRulesSettings,
    },
  ],
  Background: WorkflowsRealtime,
});
