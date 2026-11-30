import { useRouterState } from '@tanstack/react-router';
import { History, ListChecks, Workflow } from 'lucide-react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import { usePendingApprovals } from './api';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

type Tab = 'workflows' | 'runs' | 'approvals';

/** Which view the path is in: the list's `?tab=`, a run page → Runs, an editor → Definitions. */
export function workflowsView(pathname: string, search: Record<string, unknown>): Tab | null {
  if (pathname === '/workflows') {
    const tab = search['tab'];
    return tab === 'runs' || tab === 'approvals' ? tab : 'workflows';
  }
  if (pathname.startsWith('/workflows/runs/')) return 'runs';
  if (pathname.startsWith('/workflows/')) return 'workflows';
  return null;
}

/** The Workflow section sidebar (PLQ-445): the list's views that used to be tabs on the page. */
export function WorkflowViewsSection() {
  const view = useRouterState({ select: (s) => workflowsView(s.location.pathname, s.location.search as Record<string, unknown>) });
  const approvals = usePendingApprovals();
  return (
    <SidebarNavGroup>
      <SidebarLink to="/workflows" active={view === 'workflows'} icon={<Workflow />} label={t('definitions')} />
      <SidebarLink to="/workflows" search={{ tab: 'runs' }} active={view === 'runs'} icon={<History />} label={t('runs')} />
      <SidebarLink to="/workflows" search={{ tab: 'approvals' }} active={view === 'approvals'} icon={<ListChecks />} label={t('toApprove')} count={approvals.data?.length ?? 0} />
    </SidebarNavGroup>
  );
}
