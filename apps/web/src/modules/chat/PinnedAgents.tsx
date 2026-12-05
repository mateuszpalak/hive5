import { useMemo, useRef, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ellipsis, MessageSquare } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { pinAgentMenuItem, SidebarHeading, usePinnedAgents, useSession, type PinnedAgentsApi } from '@/shell';
import { Avatar, CountBadge, Menu, STATUS_LABEL, StatusDot, cn } from '@/ui';
import { dmPeer } from './format';
import { useDirectory } from './hooks';
import { useOpenDm } from './dm';
import type { ChannelSummary, DirectoryAgent } from './types';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

/** how many recent agent DMs fill the grid while nothing is pinned (two rows of three) */
export const RECENT_AGENTS = 6;

export interface AgentTile {
  agent: DirectoryAgent;
  /** the 1:1 DM with the agent, when there is one */
  dm: ChannelSummary | null;
}

/**
 * D71: which agents the grid shows. The pinned ones, in their order; with nothing pinned the agents
 * of my most recent 1:1 DMs (newest first, at most RECENT_AGENTS), so the grid is never empty for
 * someone who talks to agents. No agents (or nobody to show): no grid.
 */
export function agentTiles(pinned: readonly Id[], agents: readonly DirectoryAgent[], dms: readonly ChannelSummary[], me: Id): { tiles: AgentTile[]; recent: boolean } {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const dmOf = new Map<Id, ChannelSummary>();
  for (const c of dms) {
    const peer = dmPeer(c, me);
    if (peer?.kind === 'agent' && !dmOf.has(peer.id)) dmOf.set(peer.id, c);
  }
  if (pinned.length) {
    const tiles = pinned.flatMap((id) => {
      const agent = byId.get(id);
      return agent ? [{ agent, dm: dmOf.get(id) ?? null }] : [];
    });
    if (tiles.length) return { tiles, recent: false };
  }
  const recent = [...dmOf.entries()]
    .filter(([id, c]) => byId.has(id) && c.lastMessageAt)
    .sort(([, a], [, b]) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))
    .slice(0, RECENT_AGENTS)
    .map(([id, dm]) => ({ agent: byId.get(id)!, dm }));
  return { tiles: recent, recent: true };
}

/** "Bug Triager, working, 2 unread" */
export function tileLabel(agent: DirectoryAgent, unread: number, mentions: number): string {
  const parts = [agent.name];
  if (agent.status === 'working' || agent.status === 'blocked') parts.push(STATUS_LABEL[agent.status].toLowerCase());
  if (mentions > 0) parts.push(t('tile.mentions', { count: mentions }));
  else if (unread > 0) parts.push(t('tile.unread', { count: unread }));
  return parts.join(', ');
}

/** ←/→ one tile, ↑/↓ one row (three tiles), Home/End */
function onGridKeyDown(e: KeyboardEvent<HTMLElement>) {
  const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 };
  if (!(e.key in step) && e.key !== 'Home' && e.key !== 'End') return;
  const tiles = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-pinned-tile]'));
  const i = tiles.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tiles.length - 1 : i + (step[e.key] ?? 0);
  tiles[Math.min(tiles.length - 1, Math.max(0, next))]?.focus();
}

function Tile({ tile, active, pins, onOpen }: { tile: AgentTile; active: boolean; pins: PinnedAgentsApi; onOpen: () => void }) {
  const { agent, dm } = tile;
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const unread = dm && !active ? Math.max(dm.unread, dm.mentions) : 0;
  const mentions = dm && !active ? dm.mentions : 0;
  const live = agent.status === 'working' || agent.status === 'blocked' ? agent.status : null;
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
        aria-label={tileLabel(agent, unread, mentions)}
        aria-current={active ? 'page' : undefined}
        title={agent.name}
        onClick={onOpen}
        onKeyDown={(e) => {
          if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
            e.preventDefault();
            menuButton.current?.click();
          }
        }}
        className={cn(
          'flex w-full flex-col items-center gap-1 rounded-xl px-1 pt-2 pb-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          active ? 'bg-selected' : 'hover:bg-hover',
        )}
      >
        <span className="relative">
          <Avatar name={agent.name} src={agent.avatar} slug={agent.slug} kind="agent" size="tile" />
          {live && <StatusDot status={live} className="absolute -right-0.5 -bottom-0.5 size-3 ring-2 ring-sidebar" />}
          {unread > 0 && (
            <span aria-hidden className="absolute -top-1 -right-1.5">
              {mentions > 0 ? (
                <CountBadge count={mentions} className="h-4 min-w-4 px-1 text-2xs shadow-none ring-2 ring-sidebar" />
              ) : (
                <CountBadge count={unread} tone="quiet" className="ring-2 ring-sidebar" />
              )}
            </span>
          )}
        </span>
        <span aria-hidden className={cn('w-full truncate text-center text-xs', active || unread > 0 ? 'font-medium text-sidebar-ink' : 'text-sidebar-fg')}>
          {agent.name}
        </span>
      </button>
      <span className="absolute top-1 left-1 hidden group-focus-within/tile:flex group-hover/tile:flex has-[[aria-expanded=true]]:flex pointer-coarse:hidden">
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
              className="grid size-5 place-items-center rounded-md bg-sidebar text-sidebar-muted ring-1 ring-sidebar-ink/10 hover:text-sidebar-ink"
            >
              <Ellipsis className="size-3.5" />
            </button>
          )}
        />
      </span>
    </li>
  );
}

/**
 * D71: pinned agents as big mascot tiles at the top of the chat sidebar (a chat app). A tile opens the
 * DM with the agent (creating it the first time), shows a dot while the agent works or waits and a
 * quiet unread counter (honey for mentions). "Pin to sidebar" / "Unpin" live in the tile's "…" (and
 * right click), the DM row's "…", the agent card and the agent page.
 */
export function PinnedAgentsSection({ dms, activeId }: { dms: readonly ChannelSummary[]; activeId: string | null }) {
  const { user } = useSession();
  const { data } = useDirectory();
  const pins = usePinnedAgents();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const { tiles, recent } = useMemo(() => agentTiles(pins.pinned, data?.agents ?? [], dms, user.id), [pins.pinned, data?.agents, dms, user.id]);
  if (!tiles.length) return null;
  const label = recent ? t('recent.label') : t('pinned.label');
  return (
    <div>
      <SidebarHeading>{recent ? t('recentAgents') : t('pinned')}</SidebarHeading>
      <ul aria-label={label} className="grid grid-cols-3 gap-0.5" onKeyDown={onGridKeyDown}>
        {tiles.map((tile) => (
          <Tile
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
