import { useRouterState } from '@tanstack/react-router';
import { CircleAlert, ListChecks, Power } from 'lucide-react';
import { SidebarLink, SidebarNavGroup, useSession } from '@/shell';
import { useAutomations } from './api';

/** The list's view: `?filter=enabled|failing` (default: all). */
export type AutomationsFilter = 'all' | 'enabled' | 'failing';

export function validateAutomationsSearch(search: Record<string, unknown>): { filter?: Exclude<AutomationsFilter, 'all'> } {
  const filter = search['filter'];
  return filter === 'enabled' || filter === 'failing' ? { filter } : {};
}

/** The Automatyzacje section sidebar (PLQ-445): the list's views, which used to be a switch on the page. */
export function AutomationViewsSection() {
  const { project } = useSession();
  const view = useRouterState({
    select: (s) => (s.location.pathname === '/automations' ? ((s.location.search as { filter?: AutomationsFilter }).filter ?? 'all') : null),
  });
  const automations = useAutomations();
  // the same project scope as the list (AutomationsPage)
  const failing = (automations.data ?? []).filter((a) => (!project || !a.projectId || a.projectId === project.id) && a.lastStatus === 'failed').length;
  return (
    <SidebarNavGroup>
      <SidebarLink to="/automations" active={view === 'all'} icon={<ListChecks />} label="Wszystkie" />
      <SidebarLink to="/automations" search={{ filter: 'enabled' }} active={view === 'enabled'} icon={<Power />} label="Włączone" />
      <SidebarLink to="/automations" search={{ filter: 'failing' }} active={view === 'failing'} icon={<CircleAlert />} label={`Z błędem${failing ? ` (${failing})` : ''}`} />
    </SidebarNavGroup>
  );
}
