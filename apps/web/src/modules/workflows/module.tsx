import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { ShieldCheck, Workflow } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { usePendingApprovals, useWorkflowsRealtime } from './api';
import { ChatGateCard } from './ChatGateCard';
import { GateRulesSettings } from './GateRulesSettings';
import { TaskGateRules } from './TaskGateRules';
import { validateWorkflowsSearch, WorkflowsPage } from './WorkflowsPage';
import { WorkflowViewsSection } from './Sidebar';

function WorkflowsRealtime() {
  useWorkflowsRealtime();
  return null;
}

/** Nav badge: approvals waiting for me. */
function usePendingApprovalsBadge(): number {
  return usePendingApprovals().data?.length ?? 0;
}

/** Workflow z bramkami akceptacji (PLAN §8). Editor and live run view are lazy (React Flow). */
export default defineWebModule({
  id: 'workflows',
  slots: {
    'task.panel': [{ id: 'workflows.gate-rules', order: 10, component: TaskGateRules }],
    // a gate posted into the chat: summary + „Otwórz i zdecyduj” (decided on the run page)
    'chat.message.after': [{ id: 'workflows.gate-summary', order: 20, component: ChatGateCard }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/workflows', component: WorkflowsPage, validateSearch: validateWorkflowsSearch }),
    createRoute({
      getParentRoute: () => parent,
      path: '/workflows/runs/$runId',
      component: lazyRouteComponent(() => import('./RunPage'), 'RunPage'),
      // ?gate=<nodeId> opens the run with that gate's decision card (from „Do zatwierdzenia”)
      validateSearch: (search: Record<string, unknown>): { gate?: string } => (typeof search['gate'] === 'string' ? { gate: search['gate'] } : {}),
    }),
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
  navItems: [{ to: '/workflows', label: 'Workflow', icon: Workflow, order: 30, useBadge: usePendingApprovalsBadge }],
  sidebarSections: [{ id: 'workflows.views', nav: '/workflows', order: 10, component: WorkflowViewsSection }],
  // v3 (PLAN §15.1 p.12): org / project defaults of the gate rules card
  settingsPanels: [{ id: 'workflows-gate-rules', label: 'Reguły bramek', icon: ShieldCheck, order: 35, minRole: 'admin', component: GateRulesSettings }],
  Background: WorkflowsRealtime,
});
