import { useMemo, useRef, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ellipsis, MessageSquare } from 'lucide-react';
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

const AGENT_STATUSES: readonly AgentStatus[] = ['working', 'blocked', 'done', 'idle'];

export interface AgentTile {
  agent: DirectoryAgent;
  dm: ChannelSummary | null;
}

export function agentTiles(pinned: readonly Id[], agents: readonly DirectoryAgent[], dms: readonly ChannelSummary[], me: Id, firstId: Id | null = null): { tiles: AgentTile[]; recent: boolean } {
  const base = listedTiles(pinned, agents, dms, me);
  const first = firstId ? agents.find((a) => a.id === firstId) : undefined;
  if (!first) return base;
  const dm = dms.find((c) => {
    const peer = dmPeer(c, me);
    return peer?.kind === 'agent' && peer.id === first.id;
  });
  return { tiles: [{ agent: first, dm: dm ?? null }, ...base.tiles.filter((x) => x.agent.id !== first.id)], recent: base.recent };
}

function listedTiles(pinned: readonly Id[], agents: readonly DirectoryAgent[], dms: readonly ChannelSummary[], me: Id): { tiles: AgentTile[]; recent: boolean } {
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

export function tileLabel(agent: DirectoryAgent, unread: number, mentions: number): string {
  const parts = [agent.name];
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
  return <span className={cn('shrink-0 text-xs', agent.status === 'blocked' ? 'text-on-waiting' : 'text-muted')}>{STATUS_LABEL[agent.status].toLowerCase()}</span>;
}

function Row({ tile, active, pins, onOpen }: { tile: AgentTile; active: boolean; pins: PinnedAgentsApi; onOpen: () => void }) {
  const { agent, dm } = tile;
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
        aria-label={tileLabel(agent, unread, mentions)}
        aria-current={active ? 'page' : undefined}
        onClick={onOpen}
        onKeyDown={(e) => {
          if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
            e.preventDefault();
            menuButton.current?.click();
          }
        }}
        className={cn(
          'flex min-h-[30px] w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-touch',
          active ? 'bg-selected text-ink' : 'hover:bg-selected',
        )}
      >
        <Avatar name={agent.name} src={agent.avatar} slug={agent.slug} kind="agent" size="xs" status={AGENT_STATUSES.find((st) => st === agent.status)} />
        <span aria-hidden className={cn('min-w-0 flex-1 truncate', active || unread > 0 ? 'font-medium text-ink' : 'text-muted')}>
          {agent.name}
        </span>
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

export function PinnedAgentsSection({ dms, activeId }: { dms: readonly ChannelSummary[]; activeId: string | null }) {
  const { user } = useSession();
  const { data } = useDirectory();
  const pins = usePinnedAgents();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const guideId = useAgentList().data?.find((a) => a.builtIn)?.id ?? null;
  const { tiles, recent } = useMemo(() => agentTiles(pins.pinned, data?.agents ?? [], dms, user.id, guideId), [pins.pinned, data?.agents, dms, user.id, guideId]);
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
