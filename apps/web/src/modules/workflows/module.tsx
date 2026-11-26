import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Workflow } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { usePendingApprovals, useWorkflowsRealtime } from './api';
import { validateWorkflowsSearch, WorkflowsPage } from './WorkflowsPage';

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
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/workflows', component: WorkflowsPage, validateSearch: validateWorkflowsSearch }),
    createRoute({
      getParentRoute: () => parent,
      path: '/workflows/runs/$runId',
      component: lazyRouteComponent(() => import('./RunPage'), 'RunPage'),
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
  Background: WorkflowsRealtime,
});
