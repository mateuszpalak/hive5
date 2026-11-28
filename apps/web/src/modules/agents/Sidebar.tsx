import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Bot } from 'lucide-react';
import { SidebarAddButton, SidebarHeading, SidebarItem } from '@/shell';
import { CountBadge, StatusDot } from '@/ui';
import { useAgents, useApprovals } from './api';
import { AgentAvatar } from './components';
import { openNewAgent } from './team-templates';
import { AgentPeek } from './Peek';
import type { AgentDetails } from './types';
import './working-bee.css';

/** „Ul ożywa przy pracy”: a tiny felt bee hovering next to a working agent (still under reduced motion). */
export function WorkingBee() {
  return (
    <span role="img" aria-label="Pracuje" title="Pracuje" className="grid size-5 shrink-0 place-items-center">
      <img src="/mascots/default.webp" alt="" draggable={false} className="working-bee h-4 w-auto select-none" />
    </span>
  );
}

/** The Agenci rail badge: agents waiting for you (an approval, or blocked). */
export function useAgentsWaiting(): number {
  const { data: agents } = useAgents();
  const { data: approvals } = useApprovals();
  return useMemo(() => {
    const waiting = new Set((approvals ?? []).map((a) => a.agentId));
    for (const a of agents ?? []) if (a.status === 'blocked') waiting.add(a.id);
    return waiting.size;
  }, [agents, approvals]);
}

const ORDER: Record<AgentDetails['status'], number> = { blocked: 0, working: 1, done: 2, idle: 3 };

/**
 * The Agenci section sidebar: every agent with a live status (herdr pattern: blocked first; hover /
 * long-press = peek). The list has the panel to itself, so nothing collapses into „+N więcej”.
 */
export function AgentsSection() {
  const { data: agents, isLoading } = useAgents();
  const { data: approvals } = useApprovals();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activeId = /^\/agents\/([0-9a-f-]{36})/i.exec(pathname)?.[1] ?? null;
  const pendingByAgent = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of approvals ?? []) m.set(a.agentId, (m.get(a.agentId) ?? 0) + 1);
    return m;
  }, [approvals]);
  const sorted = useMemo(() => [...(agents ?? [])].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name, 'pl')), [agents]);

  return (
    <div>
      <SidebarHeading action={<SidebarAddButton label="Nowy agent" onClick={() => openNewAgent()} />}>
        <button type="button" className="uppercase hover:text-white" onClick={() => void navigate({ to: '/agents' })}>
          Wszyscy agenci
        </button>
      </SidebarHeading>
      <div className="space-y-px">
        {isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">Wczytywanie…</p>}
        {!isLoading && sorted.length === 0 && <SidebarItem icon={<Bot />} label="Utwórz pierwszego agenta" muted onClick={() => openNewAgent()} />}
        {sorted.map((agent) => {
          const pending = pendingByAgent.get(agent.id) ?? 0;
          return (
            <AgentPeek key={agent.id} agent={agent}>
            <SidebarItem
              active={agent.id === activeId}
              icon={<AgentAvatar agent={agent} size="xs" />}
              label={<span className={agent.status === 'done' || agent.status === 'blocked' ? 'font-semibold text-white' : undefined}>{agent.name}</span>}
              muted={agent.status === 'idle' && agent.id !== activeId}
              trailing={pending > 0 ? <CountBadge count={pending} /> : agent.status === 'working' ? <WorkingBee /> : agent.status !== 'idle' ? <StatusDot status={agent.status} /> : undefined}
              onClick={() => void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } })}
            />
            </AgentPeek>
          );
        })}
      </div>
    </div>
  );
}
