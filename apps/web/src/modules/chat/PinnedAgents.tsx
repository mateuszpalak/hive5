import { useMemo, useRef, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ellipsis, MessageSquare, Pin } from 'lucide-react';
import type { AgentStatus, Id } from '@hive/contracts';
import { pinAgentMenuItem, SidebarHeading, useAgentList, usePinnedAgents, useSession, type PinnedAgentsApi } from '@/shell';
import { Avatar, CountBadge, Menu, STATUS_LABEL, cn } from '@/ui';
import { dmPeer } from './format';
import { useDirectory } from './hooks';
import { useOpenDm } from './dm';
import type { ChannelSummary, DirectoryAgent } from './types';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

export const RECENT_AGENTS = 6;

const LIVE_STATUSES: readonly AgentStatus[] = ['working', 'blocked'];

export interface AgentTile {
  agent: DirectoryAgent;
  dm: ChannelSummary | null;
  pinned: boolean;
}

export const LIVE_AGENTS = 6;

function liveAgents(agents: readonly DirectoryAgent[]): DirectoryAgent[] {
  return [...agents.filter((a) => a.status === 'blocked'), ...agents.filter((a) => a.status === 'working')].slice(0, LIVE_AGENTS);
}

export function agentTiles(pinned: readonly Id[], agents: readonly DirectoryAgent[], dms: readonly ChannelSummary[], me: Id, firstId: Id | null = null): { tiles: AgentTile[]; recent: boolean } {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const dmOf = agentDms(dms, me);
  const first = firstId ? byId.get(firstId) : undefined;
  const pinnedAgents = pinned.flatMap((id) => byId.get(id) ?? []);
  const ordered = [...pinnedAgents, ...liveAgents(agents), ...(first ? [first] : []), ...recentAgents(byId, dmOf)];
  const pinnedIds = new Set(pinnedAgents.map((a) => a.id));
  const seen = new Set<Id>();
  const tiles = ordered.flatMap((agent) => {
    if (seen.has(agent.id)) return [];
    seen.add(agent.id);
    return [{ agent, dm: dmOf.get(agent.id) ?? null, pinned: pinnedIds.has(agent.id) }];
  });
  return { tiles, recent: pinnedAgents.length === 0 };
}

function agentDms(dms: readonly ChannelSummary[], me: Id): Map<Id, ChannelSummary> {
  const dmOf = new Map<Id, ChannelSummary>();
  for (const c of dms) {
    const peer = dmPeer(c, me);
    if (peer?.kind === 'agent' && !dmOf.has(peer.id)) dmOf.set(peer.id, c);
  }
  return dmOf;
}

function recentAgents(byId: ReadonlyMap<Id, DirectoryAgent>, dmOf: ReadonlyMap<Id, ChannelSummary>): DirectoryAgent[] {
  return [...dmOf.entries()]
    .filter(([id, c]) => byId.has(id) && c.lastMessageAt)
    .sort(([, a], [, b]) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))
    .slice(0, RECENT_AGENTS)
    .flatMap(([id]) => byId.get(id) ?? []);
}

export function tileLabel(agent: DirectoryAgent, unread: number, mentions: number, pinned = false): string {
  const parts = [agent.name];
  if (pinned) parts.push(t('tile.pinned'));
  if (agent.status === 'working' || agent.status === 'blocked') parts.push(STATUS_LABEL[agent.status].toLowerCase());
  if (mentions > 0) parts.push(t('tile.mentions', { count: mentions }));
  else if (unread > 0) parts.push(t('tile.unread', { count: unread }));
  return parts.join(', ');
}

function onListKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-pinned-tile]'));
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1);
  rows[Math.min(rows.length - 1, Math.max(0, next))]?.focus();
}

function StateWord({ agent }: { agent: DirectoryAgent }) {
  if (agent.status !== 'working' && agent.status !== 'blocked') return null;
  return <span className={cn('shrink-0 text-xs', agent.status === 'blocked' ? 'text-on-waiting' : 'text-muted')}>{t(agent.status === 'blocked' ? 'state.waiting' : 'state.working')}</span>;
}

function Row({ tile, active, pins, onOpen }: { tile: AgentTile; active: boolean; pins: PinnedAgentsApi; onOpen: () => void }) {
  const { agent, dm, pinned } = tile;
  const live = LIVE_STATUSES.find((st) => st === agent.status);
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const unread = dm && !active ? Math.max(dm.unread, dm.mentions) : 0;
  const mentions = dm && !active ? dm.mentions : 0;
  const menu = [{ label: t('open'), icon: <MessageSquare />, onSelect: onOpen }, pinAgentMenuItem(pins, agent.id)];
  return (
    <li
      className="group/tile relative min-w-0"
      onContextMenu={(e) => {
        e.preventDefault();
        menuButton.current?.click();
      }}
    >
      <button
        type="button"
        data-pinned-tile
        aria-label={tileLabel(agent, unread, mentions, pinned)}
        aria-current={active ? 'page' : undefined}
        onClick={onOpen}
        onKeyDown={(e) => {
          if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
            e.preventDefault();
            menuButton.current?.click();
          }
        }}
        className={cn(
          'flex min-h-[30px] w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-touch',
          active ? 'bg-selected text-ink' : 'hover:bg-selected',
        )}
      >
        <Avatar name={agent.name} src={agent.avatar} slug={agent.slug} kind="agent" size="xs" {...(live ? { status: live } : {})} />
        <span aria-hidden className={cn('min-w-0 flex-1 truncate', active || unread > 0 ? 'font-medium text-ink' : 'text-muted')}>
          {agent.name}
        </span>
        {pinned && <Pin aria-hidden data-pinned-mark className="size-3 shrink-0 -rotate-45 text-subtle" />}
        <StateWord agent={agent} />
        {unread > 0 && (
          <span aria-hidden className="shrink-0 group-hover/tile:invisible group-focus-within/tile:invisible">
            {mentions > 0 ? <CountBadge count={mentions} /> : <CountBadge count={unread} tone="quiet" />}
          </span>
        )}
      </button>
      <span className="absolute top-1/2 right-1 hidden -translate-y-1/2 group-focus-within/tile:flex group-hover/tile:flex has-[[aria-expanded=true]]:flex pointer-coarse:hidden">
        <Menu
          items={menu}
          trigger={(p) => (
            <button
              {...p}
              ref={(el) => {
                p.ref(el);
                menuButton.current = el;
              }}
              type="button"
              tabIndex={-1}
              aria-label={t('tile.options', { name: agent.name })}
              title={t('tile.options', { name: agent.name })}
              className="grid size-5 place-items-center rounded-sm bg-panel text-muted ring-1 ring-line-strong hover:text-ink"
            >
              <Ellipsis className="size-3.5" />
            </button>
          )}
        />
      </span>
    </li>
  );
}

export function useAgentTiles(dms: readonly ChannelSummary[]): { tiles: AgentTile[]; recent: boolean } {
  const { user } = useSession();
  const { data } = useDirectory();
  const { pinned } = usePinnedAgents();
  const guideId = useAgentList().data?.find((a) => a.builtIn)?.id ?? null;
  return useMemo(() => agentTiles(pinned, data?.agents ?? [], dms, user.id, guideId), [pinned, data?.agents, dms, user.id, guideId]);
}

export function PinnedAgentsSection({ dms, activeId }: { dms: readonly ChannelSummary[]; activeId: string | null }) {
  const pins = usePinnedAgents();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const { tiles, recent } = useAgentTiles(dms);
  if (!tiles.length) return null;
  const label = recent ? t('recent.label') : t('pinned.label');
  return (
    <div>
      <SidebarHeading>{t('agents')}</SidebarHeading>
      <ul aria-label={label} className="space-y-px" onKeyDown={onListKeyDown}>
        {tiles.map((tile) => (
          <Row
            key={tile.agent.id}
            tile={tile}
            pins={pins}
            active={!!tile.dm && tile.dm.id === activeId}
            onOpen={() => (tile.dm ? void navigate({ to: '/chat/$channelId', params: { channelId: tile.dm.id } }) : openDm.mutate([{ kind: 'agent', id: tile.agent.id }]))}
          />
        ))}
      </ul>
    </div>
  );
}
