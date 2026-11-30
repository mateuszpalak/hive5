import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Bot, Gauge, LayoutGrid } from 'lucide-react';
import {
  arrangeGroups,
  nudgeItem,
  REST_GROUP,
  SidebarAddButton,
  SidebarHeading,
  SidebarItem,
  SidebarLink,
  SidebarNavGroup,
  SidebarTree,
  SidebarTreeGroup,
  SidebarTreeItem,
  SidebarTreeOverlay,
  compareText,
  useGroupActions,
  useSidebarGroups,
  type GroupCopy,
  type TreeContainer,
} from '@/shell';
import { CountBadge, StatusDot, StatusText, agentStatus, statusLabel } from '@/ui';
import { useAgents, useApprovals } from './api';
import { AgentAvatar } from './components';
import { AgentPeek } from './Peek';
import { openNewAgent } from './team-templates';
import type { AgentDetails } from './types';
import './working-bee.css';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

/** The Agenci section's pages (PLQ-445): the overview (with approvals waiting for me) and Hive5's own decisions. */
export function AgentViewsSection() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: approvals } = useApprovals();
  return (
    <SidebarNavGroup>
      <SidebarLink to="/agents" active={pathname === '/agents'} icon={<LayoutGrid />} label={t('sidebar.overview')} count={approvals?.length ?? 0} />
      <SidebarLink to="/agents/decided" active={pathname === '/agents/decided'} icon={<Gauge />} label={t('sidebar.decided')} />
    </SidebarNavGroup>
  );
}

/** "The hive comes alive at work": a tiny felt bee hovering next to a working agent (still under reduced motion). */
export function WorkingBee({ status }: { status?: string | null }) {
  // F11: the bee's tooltip says what the agent is busy with (its `set_status` line)
  const label = status ? t('sidebar.workingOn', { status }) : t('sidebar.working');
  return (
    <span role="img" aria-label={label} title={label} className="grid size-5 shrink-0 place-items-center">
      <img src="/mascots/default.webp" alt="" draggable={false} className="working-bee h-4 w-auto select-none" />
    </span>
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

const ORDER: Record<AgentDetails['status'], number> = { blocked: 0, working: 1, done: 2, idle: 3 };

/** idea U8: agent groups: the copy of the shared group tree */
const GROUP_COPY: GroupCopy = {
  get moveTo() {
    return t('group.moveTo');
  },
  get none() {
    return t('group.none');
  },
  get create() {
    return t('group.create');
  },
  get remove() {
    return t('group.remove');
  },
  removed: (name) => t('group.removed', { name }),
  get reset() {
    return t('group.reset');
  },
  get publish() {
    return t('group.publish');
  },
  get unpublish() {
    return t('group.unpublish');
  },
  get published() {
    return t('group.published');
  },
  get emptyHint() {
    return t('group.emptyHint');
  },
};

/** the automatic group on top: agents running right now (they leave their own group while they work) */
export const WORKING_GROUP = '__working';

/** "2 waiting for you" (screen readers: the badge of a collapsed group) */
export function waitingAgentsLabel(n: number): string {
  return t('sidebar.waiting', { count: n });
}

/**
 * The Agenci section sidebar: every agent with a live status (herdr pattern; hover / long-press =
 * peek), in the person's groups (idea U8) under an automatic "Working now" group. A collapsed
 * group shows how many of its agents wait for you. The list has the panel to itself, so nothing
 * collapses into "+N more".
 */
export function AgentsSection() {
  const { data: agents, isLoading } = useAgents();
  const { data: approvals } = useApprovals();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activeId = /^\/agents\/([0-9a-f-]{36})/i.exec(pathname)?.[1] ?? null;
  const sg = useSidebarGroups('agents');
  const actions = useGroupActions(sg, GROUP_COPY);
  const pendingByAgent = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of approvals ?? []) m.set(a.agentId, (m.get(a.agentId) ?? 0) + 1);
    return m;
  }, [approvals]);
  const sorted = useMemo(() => [...(agents ?? [])].sort((a, b) => ORDER[a.status] - ORDER[b.status] || compareText(a.name, b.name)), [agents]);
  const byId = useMemo(() => new Map(sorted.map((a) => [a.id, a])), [sorted]);
  const arranged = useMemo(() => arrangeGroups(sorted, sg.groups, (a) => a.id), [sorted, sg.groups]);

  const working = sorted.filter((a) => a.status === 'working');
  const waiting = (list: AgentDetails[]) => list.filter((a) => a.status === 'blocked' || (pendingByAgent.get(a.id) ?? 0) > 0).length;
  const idle = (list: AgentDetails[]) => list.filter((a) => a.status !== 'working');
  const blocks = [
    ...(working.length ? [{ id: WORKING_GROUP, kind: 'auto' as const, name: t('sidebar.workingNow'), group: null, members: working }] : []),
    ...arranged.groups.map(({ group, members }) => ({ id: group.id, kind: 'custom' as const, name: group.name, group, members: idle(members) })),
    { id: REST_GROUP, kind: 'rest' as const, name: sg.groups.length ? t('sidebar.otherAgents') : t('sidebar.allAgents'), group: null, members: idle(arranged.rest) },
  ].map((b) => ({ ...b, collapsed: sg.isCollapsed(b.id), waiting: waiting(b.members) }));
  const containers: TreeContainer[] = blocks.map((b) => ({ id: b.id, kind: b.kind, collapsed: b.collapsed, ids: b.collapsed ? [] : b.members.map((a) => a.id) }));
  const open = (id: string) => void navigate({ to: '/agents/$agentId', params: { agentId: id } });

  const row = (agent: AgentDetails, groupId: string, kind: 'custom' | 'rest' | 'auto') => {
    const pending = pendingByAgent.get(agent.id) ?? 0;
    const line = agentStatus(agent);
    return (
      <AgentPeek key={agent.id} agent={agent}>
        <SidebarTreeItem
          id={agent.id}
          groupId={groupId}
          kind={kind}
          name={agent.name}
          active={agent.id === activeId}
          icon={<AgentAvatar agent={agent} size="xs" />}
          label={
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className={agent.status === 'done' || agent.status === 'blocked' ? 'max-w-[70%] shrink-0 truncate font-semibold text-white' : 'max-w-[70%] shrink-0 truncate'}>{agent.name}</span>
              <StatusText status={line} className="text-xs text-sidebar-muted" />
            </span>
          }
          muted={agent.status === 'idle' && agent.id !== activeId}
          trailing={
            pending > 0 ? (
              <CountBadge count={pending} />
            ) : agent.status === 'working' ? (
              <WorkingBee status={line ? statusLabel(line) : null} />
            ) : agent.status !== 'idle' ? (
              <StatusDot status={agent.status} />
            ) : undefined
          }
          onOpen={() => open(agent.id)}
          menu={actions.itemMenu(agent.id, [{ label: t('open'), icon: <Bot />, onSelect: () => open(agent.id) }])}
          {...(kind === 'custom' ? { onMove: (delta: -1 | 1) => sg.setGroups((cur) => nudgeItem(cur, agent.id, delta)) } : {})}
        />
      </AgentPeek>
    );
  };

  if (!isLoading && sorted.length === 0) {
    return (
      <div>
        <SidebarHeading action={<SidebarAddButton label={t('newAgent')} onClick={() => openNewAgent()} />}>{t('sidebar.allAgents')}</SidebarHeading>
        <SidebarItem icon={<Bot />} label={t('sidebar.createFirst')} muted onClick={() => openNewAgent()} />
      </div>
    );
  }

  return (
    <SidebarTree
      label={t('nav')}
      groups={sg.groups}
      onGroupsChange={(next) => sg.setGroups(next)}
      containers={containers}
      renderOverlay={(drag) => {
        if (drag.type === 'group') return <SidebarTreeOverlay label={sg.groups.find((g) => g.id === drag.id)?.name ?? ''} heading />;
        const agent = byId.get(drag.id);
        return <SidebarTreeOverlay icon={agent ? <AgentAvatar agent={agent} size="xs" /> : <Bot />} label={agent?.name ?? ''} />;
      }}
    >
      {(order, dragging) =>
        blocks.map((b) => {
          const ids = order(b.id);
          const items = ids.map((id) => byId.get(id)).filter((a): a is AgentDetails => !!a);
          return (
            <SidebarTreeGroup
              key={b.id}
              id={b.id}
              kind={b.kind}
              name={b.name}
              collapsed={b.collapsed}
              onCollapsedChange={(v) => sg.setCollapsed(b.id, v)}
              badge={b.kind === 'auto' ? b.members.length : b.waiting}
              badgeLabel={b.kind === 'auto' ? t('sidebar.workingCount', { count: b.members.length }) : waitingAgentsLabel(b.waiting)}
              ids={ids}
              dragging={!!dragging}
              emptyHint={GROUP_COPY.emptyHint}
              {...(b.kind === 'rest'
                ? {
                    menu: [{ label: t('sidebar.listAll'), icon: <Bot />, onSelect: () => void navigate({ to: '/agents' }) }, { type: 'separator' as const }, ...actions.layoutMenu()],
                    action: <SidebarAddButton label={t('newAgent')} onClick={() => openNewAgent()} />,
                  }
                : b.kind === 'custom'
                  ? {
                      menu: actions.groupMenu(b.group!),
                      renaming: actions.renaming === b.id,
                      onRename: actions.rename(b.id),
                      onStartRename: () => actions.setRenaming(b.id),
                      onMove: actions.move(b.id),
                    }
                  : {})}
            >
              {b.kind === 'rest' && isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">{t('loading')}</p>}
              {items.map((a) => row(a, b.id, b.kind))}
            </SidebarTreeGroup>
          );
        })
      }
    </SidebarTree>
  );
}
