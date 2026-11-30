import { useRouterState } from '@tanstack/react-router';
import { Users } from 'lucide-react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import { useHandoffs } from './api';
import { teamMessages } from './messages';

/** The Dashboard's sidebar: "Team limits" (/team has no nav item of its own), with the requests waiting for me. */
export function TeamSidebarLink() {
  const { t } = teamMessages.useT();
  const active = useRouterState({ select: (s) => s.location.pathname === '/team' });
  const incoming = useHandoffs('incoming');
  const pending = (incoming.data ?? []).filter((h) => h.status === 'pending').length;
  return (
    <SidebarNavGroup label={t('nav.group')}>
      <SidebarLink to="/team" active={active} icon={<Users />} label={t('teamLimits')} count={pending} />
    </SidebarNavGroup>
  );
}
