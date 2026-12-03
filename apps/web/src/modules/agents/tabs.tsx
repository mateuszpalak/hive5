import { useMemo } from 'react';
import { Gauge, LayoutGrid } from 'lucide-react';
import { NavTabs } from '@/ui';
import { useAgents, useApprovals } from './api';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

type AgentsTab = 'overview' | 'decided';

/**
 * The Agents screen's tabs (D59): the overview (every agent, approvals waiting for me: counted on
 * the tab) and Hive5's own decisions (/agents/decided). Agents are no longer listed in the sidebar:
 * the overview lists them all.
 */
export function AgentsTabs({ value }: { value: AgentsTab }) {
  const { data: approvals } = useApprovals();
  return (
    <NavTabs<AgentsTab>
      label={t('nav')}
      value={value}
      items={[
        { id: 'overview', label: t('sidebar.overview'), icon: <LayoutGrid />, to: '/agents', count: approvals?.length ?? 0 },
        { id: 'decided', label: t('sidebar.decided'), icon: <Gauge />, to: '/agents/decided' },
      ]}
    />
  );
}

/** The Agents sidebar badge: agents waiting for you (an approval, or blocked). */
export function useAgentsWaiting(): number {
  const { data: agents } = useAgents();
  const { data: approvals } = useApprovals();
  return useMemo(() => {
    const waiting = new Set((approvals ?? []).map((a) => a.agentId));
    for (const a of agents ?? []) if (a.status === 'blocked') waiting.add(a.id);
    return waiting.size;
  }, [agents, approvals]);
}
