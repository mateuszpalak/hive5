import { useMemo } from 'react';
import { Gauge, LayoutGrid } from 'lucide-react';
import { NavTabs, type PageWidth } from '@/ui';
import { useAgents, useApprovals } from './api';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

type AgentsTab = 'overview' | 'decided';

export function AgentsTabs({ value, width }: { value: AgentsTab; width?: PageWidth }) {
  const { data: approvals } = useApprovals();
  return (
    <NavTabs<AgentsTab>
      label={t('nav')}
      {...(width ? { width } : {})}
      value={value}
      items={[
        { id: 'overview', label: t('sidebar.overview'), icon: <LayoutGrid />, to: '/agents', count: approvals?.length ?? 0 },
        { id: 'decided', label: t('sidebar.decided'), icon: <Gauge />, to: '/agents/decided' },
      ]}
    />
  );
}

export function useAgentsWaiting(): number {
  const { data: agents } = useAgents();
  const { data: approvals } = useApprovals();
  return useMemo(() => {
    const waiting = new Set((approvals ?? []).map((a) => a.agentId));
    for (const a of agents ?? []) if (a.status === 'blocked') waiting.add(a.id);
    return waiting.size;
  }, [agents, approvals]);
}
