import { useRouterState } from '@tanstack/react-router';
import { Users } from 'lucide-react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import { useHandoffs } from './api';

/** The Dashboard's sidebar: "Team limits" (/team has no rail item), with the requests waiting for me. */
export function TeamSidebarLink() {
  const active = useRouterState({ select: (s) => s.location.pathname === '/team' });
  const incoming = useHandoffs('incoming');
  const pending = (incoming.data ?? []).filter((h) => h.status === 'pending').length;
  return (
    <SidebarNavGroup label="Zespół">
      <SidebarLink to="/team" active={active} icon={<Users />} label="Limity zespołu" count={pending} />
    </SidebarNavGroup>
  );
}
