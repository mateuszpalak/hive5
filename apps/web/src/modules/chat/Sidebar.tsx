import { useMemo, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { BellRing, Hash, Lock, Plus, Search, Users } from 'lucide-react';
import {
  collapseList,
  moduleMenuItems,
  SidebarAddButton,
  SidebarHeading,
  SidebarItem,
  SidebarMore,
  usePresence,
  useSession,
  useSidebarExpanded,
  useSidebarFilter,
  type SidebarFilter,
} from '@/shell';
import { Avatar, Button, CountBadge, Menu, StatusMark, agentStatus, cn, personStatus } from '@/ui';
import { DEFAULT_MASCOT } from '@/ui/mascots';
import { channelTitle, dmPeer, isDirect, sortChannels, sortDirect } from './format';
import { useChannels, useDirectory, useLookup } from './hooks';
import { useReminderSummary } from './reminders/hooks';
import { openChatDialog } from './store';
import type { ChannelSummary } from './types';

function useActiveChannelId(): string | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const m = /^\/chat\/([0-9a-f-]{36})/i.exec(pathname);
  return m?.[1] ?? null;
}

function Label({ text, unread }: { text: string; unread: boolean }) {
  return <span className={cn(unread && 'font-semibold text-white')}>{text}</span>;
}

/** how many rows a list shows before „+N więcej” — keeps the DM and agent headers in view at 900 px */
const LIST_LIMIT = 5;

const isUnread = (c: ChannelSummary, active: string | null) => c.id !== active && (c.unread > 0 || c.mentions > 0);
const isAgentDm = (c: ChannelSummary, me: string) => dmPeer(c, me)?.kind === 'agent';

/** Does the conversation belong under the sidebar filter at all (read or not)? */
function inScope(c: ChannelSummary, filter: SidebarFilter, me: string): boolean {
  if (filter === 'dm') return isDirect(c);
  if (filter === 'agents') return isAgentDm(c, me);
  if (filter === 'mentions') return c.mentions > 0;
  return true;
}

/** Conversations the sidebar can show for the current project (channels filtered by project, every DM). */
function useVisibleChannels() {
  const { project } = useSession();
  const { data, isLoading } = useChannels();
  return useMemo(() => {
    const all = data ?? [];
    return {
      isLoading,
      channels: sortChannels(all.filter((c) => !isDirect(c) && (!project || !c.projectId || c.projectId === project.id))),
      dms: sortDirect(all.filter(isDirect)),
    };
  }, [data, isLoading, project]);
}

/** Counts on the sidebar filter switch: conversations with something new under each filter. */
export function useChatSidebarCounts(): Partial<Record<SidebarFilter, number>> {
  const { user } = useSession();
  const { channels, dms } = useVisibleChannels();
  const active = useActiveChannelId();
  return useMemo(() => {
    const unread = [...dms, ...channels].filter((c) => isUnread(c, active));
    return {
      unread: unread.length,
      mentions: unread.filter((c) => c.mentions > 0).length,
      dm: unread.filter(isDirect).length,
      agents: unread.filter((c) => isAgentDm(c, user.id)).length,
    };
  }, [channels, dms, active, user.id]);
}

const EMPTY: Partial<Record<SidebarFilter, string>> = {
  unread: 'Brak nieprzeczytanych — wszystko przeczytane',
  mentions: 'Brak wzmianek — nikt Cię nie oznaczył',
};

function EmptyFilter({ filter }: { filter: SidebarFilter }) {
  const [, setFilter] = useSidebarFilter();
  return (
    <div className="flex flex-col items-center gap-2 px-3 pt-4 pb-2 text-center">
      <img src={DEFAULT_MASCOT} alt="" draggable={false} className="h-10 w-auto select-none" />
      <p className="text-sm text-balance text-sidebar-fg">{EMPTY[filter]}</p>
      <button type="button" onClick={() => setFilter('all')} className="rounded-md px-2 py-0.5 text-sm text-sidebar-muted underline underline-offset-2 hover:text-white">
        Pokaż wszystkie rozmowy
      </button>
    </div>
  );
}

/**
 * „Nieprzeczytane” pinned above the channels: every conversation with something new, so an unread DM
 * never hides below the fold of a long channel list. Hidden when everything is read.
 *
 * Under the „Nieprzeczytane” / „Wzmianki” filters this is the whole list: it shows an empty state when
 * nothing matches, and keeps the conversation you just opened from it in place (otherwise it would
 * vanish the moment it is read).
 */
export function UnreadSection() {
  const { user } = useSession();
  const { channels, dms } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const [filter] = useSidebarFilter();
  const [opened, setOpened] = useState<string | null>(null);
  const standalone = filter === 'unread' || filter === 'mentions';
  const items = useMemo(() => {
    const list = [...dms, ...channels].filter((c) => inScope(c, filter, user.id) && (isUnread(c, active) || (standalone && c.id === active && c.id === opened)));
    // mentions and DMs first (they are addressed to me), then the rest, newest first
    const weight = (c: ChannelSummary) => (c.mentions > 0 ? 2 : isDirect(c) ? 1 : 0);
    return list.sort((a, b) => weight(b) - weight(a) || (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  }, [channels, dms, active, filter, standalone, opened, user.id]);
  if (items.length === 0) return standalone ? <EmptyFilter filter={filter} /> : null;
  return (
    <div>
      <SidebarHeading>{filter === 'mentions' ? 'Wzmianki' : 'Nieprzeczytane'}</SidebarHeading>
      <div className="space-y-px">
        {items.map((c) => {
          const direct = isDirect(c);
          const unread = isUnread(c, active);
          return (
            <SidebarItem
              key={c.id}
              active={c.id === active}
              icon={direct ? <DmIcon channel={c} me={user.id} /> : c.kind === 'private' ? <Lock /> : <Hash />}
              label={direct ? <DmLabel channel={c} me={user.id} text={channelTitle(c, user.id, lookup)} unread={unread} /> : <Label text={c.name} unread={unread} />}
              trailing={unread ? <CountBadge count={direct ? Math.max(c.unread, c.mentions) : c.mentions} /> : undefined}
              onClick={() => {
                setOpened(c.id);
                void navigate({ to: '/chat/$channelId', params: { channelId: c.id } });
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export function ChannelsSection() {
  const { channels: all, isLoading } = useVisibleChannels();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const reminders = useReminderSummary().data;
  const onReminders = useRouterState({ select: (s) => s.location.pathname === '/chat/reminders' });
  const [expanded, toggle] = useSidebarExpanded('chat.channels');
  // unread channels live in „Nieprzeczytane” above
  const channels = useMemo(() => all.filter((c) => !isUnread(c, active)), [all, active]);
  const { shown, hidden } = expanded ? { shown: channels, hidden: 0 } : collapseList(channels, LIST_LIMIT, (c) => c.id === active);
  const showReminders = (reminders?.due ?? 0) > 0 || onReminders;
  return (
    <div>
      <SidebarHeading
        action={
          <Menu
            align="end"
            items={[
              { label: 'Utwórz kanał', icon: <Hash />, onSelect: () => openChatDialog('create-channel') },
              ...moduleMenuItems('channel.create').map((it) => ({ label: it.label, icon: it.icon ? <it.icon /> : undefined, onSelect: () => void navigate({ to: it.to }) })),
              { label: 'Przeglądaj kanały', icon: <Search />, onSelect: () => openChatDialog('browse-channels') },
              { label: 'Przypomnienia', icon: <BellRing />, onSelect: () => void navigate({ to: '/chat/reminders' }) },
            ]}
            trigger={(p) => (
              <Button {...p} variant="ghost" size="icon-sm" aria-label="Dodaj kanał" title="Dodaj kanał" className="size-6 text-sidebar-muted hover:bg-sidebar-hover hover:text-white">
                <Plus className="size-3.5" />
              </Button>
            )}
          />
        }
      >
        Kanały
      </SidebarHeading>
      <div className="space-y-px">
        {isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">Wczytywanie…</p>}
        {shown.map((c) => (
          <SidebarItem
            key={c.id}
            active={c.id === active}
            icon={c.kind === 'private' ? <Lock /> : <Hash />}
            label={<Label text={c.name} unread={false} />}
            muted={c.id !== active}
            onClick={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
          />
        ))}
        <SidebarMore hidden={hidden} expanded={expanded} onToggle={toggle} />
        {(hidden === 0 || expanded) && <SidebarItem icon={<Search />} label="Przeglądaj kanały" muted onClick={() => openChatDialog('browse-channels')} />}
        {showReminders && (
          <SidebarItem
            active={onReminders}
            icon={<BellRing />}
            label={<Label text="Przypomnienia" unread={(reminders?.due ?? 0) > 0 && !onReminders} />}
            muted={!reminders?.due && !onReminders}
            trailing={!onReminders ? <CountBadge count={reminders?.due ?? 0} /> : undefined}
            onClick={() => void navigate({ to: '/chat/reminders' })}
          />
        )}
      </div>
    </div>
  );
}

function DmIcon({ channel, me }: { channel: ChannelSummary; me: string }) {
  const { data } = useDirectory();
  const peer = dmPeer(channel, me);
  const presence = usePresence(peer?.kind === 'user' ? peer.id : null);
  if (!peer) return <Users />;
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? 'Agent'} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="xs" />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size="xs" status={presence} />;
}

/** F11: the DM peer's status (a person's profile status, an agent's `set_status` line) as a mark */
function DmStatus({ channel, me }: { channel: ChannelSummary; me: string }) {
  const { data } = useDirectory();
  const peer = dmPeer(channel, me);
  if (!peer) return null;
  const status = peer.kind === 'agent' ? agentStatus(data?.agents.find((x) => x.id === peer.id)) : personStatus(data?.users.find((x) => x.id === peer.id));
  return <StatusMark status={status} />;
}

/** name + status mark of a DM row */
function DmLabel({ channel, me, text, unread }: { channel: ChannelSummary; me: string; text: string; unread: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="min-w-0 truncate">
        <Label text={text} unread={unread} />
      </span>
      <DmStatus channel={channel} me={me} />
    </span>
  );
}

/** „Wiadomości”: every DM; under „DM” all of them uncollapsed, under „Agenci” only conversations with agents. */
export function DirectMessagesSection() {
  const { user } = useSession();
  const { dms: every } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const [filter] = useSidebarFilter();
  const [expandedPref, toggle] = useSidebarExpanded('chat.dms');
  // a filter shows every match — „+N więcej” is only for the full sidebar
  const expanded = expandedPref || filter !== 'all';
  const all = useMemo(() => (filter === 'agents' ? every.filter((c) => isAgentDm(c, user.id)) : every), [every, filter, user.id]);
  // unread conversations live in „Nieprzeczytane” above
  const dms = useMemo(() => all.filter((c) => !isUnread(c, active)), [all, active]);
  const { shown, hidden } = expanded ? { shown: dms, hidden: 0 } : collapseList(dms, LIST_LIMIT, (c) => c.id === active);
  return (
    <div>
      <SidebarHeading action={<SidebarAddButton label="Nowa wiadomość" onClick={() => openChatDialog('new-dm')} />}>Wiadomości</SidebarHeading>
      <div className="space-y-px">
        {all.length === 0 && (
          <button type="button" onClick={() => openChatDialog('new-dm')} className="px-2 py-1 text-left text-sm text-sidebar-muted hover:text-sidebar-fg">
            {filter === 'agents' ? 'Napisz do agenta…' : 'Napisz do kogoś lub do agenta…'}
          </button>
        )}
        {shown.map((c) => (
          <SidebarItem
            key={c.id}
            active={c.id === active}
            icon={<DmIcon channel={c} me={user.id} />}
            label={<DmLabel channel={c} me={user.id} text={channelTitle(c, user.id, lookup)} unread={false} />}
            muted={c.id !== active}
            onClick={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
          />
        ))}
        {all.length > 0 && dms.length === 0 && <p className="px-2 py-[3px] text-sm text-sidebar-muted">Nowe rozmowy są wyżej</p>}
        {filter === 'all' && <SidebarMore hidden={hidden} expanded={expanded} onToggle={toggle} />}
      </div>
    </div>
  );
}
