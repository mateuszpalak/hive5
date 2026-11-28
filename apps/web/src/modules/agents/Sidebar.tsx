import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Bot } from 'lucide-react';
import { SidebarAddButton, SidebarHeading, SidebarItem } from '@/shell';
import { CountBadge, StatusDot, StatusText, agentStatus, statusLabel } from '@/ui';
import { useAgents, useApprovals } from './api';
import { AgentAvatar } from './components';
import { AgentPeek } from './Peek';
import type { AgentDetails } from './types';
import './working-bee.css';

/** „Ul ożywa przy pracy”: a tiny felt bee hovering next to a working agent (still under reduced motion). */
export function WorkingBee({ status }: { status?: string | null }) {
  // F11: the bee's tooltip says what the agent is busy with (its `set_status` line)
  const label = status ? `Pracuje: ${status}` : 'Pracuje';
  return (
    <span role="img" aria-label={label} title={label} className="grid size-5 shrink-0 place-items-center">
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
      <SidebarHeading action={<SidebarAddButton label="Nowy agent" onClick={() => void navigate({ to: '/agents/new' })} />}>
        <button type="button" className="uppercase hover:text-white" onClick={() => void navigate({ to: '/agents' })}>
          Wszyscy agenci
        </button>
      </SidebarHeading>
      <div className="space-y-px">
        {isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">Wczytywanie…</p>}
        {!isLoading && sorted.length === 0 && <SidebarItem icon={<Bot />} label="Utwórz pierwszego agenta" muted onClick={() => void navigate({ to: '/agents/new' })} />}
        {sorted.map((agent) => {
          const pending = pendingByAgent.get(agent.id) ?? 0;
          const line = agentStatus(agent);
          return (
            <AgentPeek key={agent.id} agent={agent}>
            <SidebarItem
              active={agent.id === activeId}
              icon={<AgentAvatar agent={agent} size="xs" />}
              label={
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className={agent.status === 'done' || agent.status === 'blocked' ? 'max-w-[70%] shrink-0 truncate font-semibold text-white' : 'max-w-[70%] shrink-0 truncate'}>{agent.name}</span>
                  <StatusText status={line} className="text-xs text-sidebar-muted" />
                </span>
              }
              muted={agent.status === 'idle' && agent.id !== activeId}
              trailing={pending > 0 ? <CountBadge count={pending} /> : agent.status === 'working' ? <WorkingBee status={line ? statusLabel(line) : null} /> : agent.status !== 'idle' ? <StatusDot status={agent.status} /> : undefined}
              onClick={() => void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } })}
            />
            </AgentPeek>
          );
        })}
      </div>
    </div>
  );
}
