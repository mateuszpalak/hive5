import { useMemo, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { BellRing, Contact, Hash, Lock, Plus, Search, Users } from 'lucide-react';
import {
  arrangeGroups,
  collapseList,
  moduleMenuItems,
  nudgeItem,
  REST_GROUP,
  SidebarAddButton,
  SidebarHeading,
  SidebarItem,
  SidebarLink,
  SidebarMore,
  SidebarTree,
  SidebarTreeGroup,
  SidebarTreeItem,
  SidebarTreeMore,
  SidebarTreeOverlay,
  useGroupActions,
  usePresence,
  useSession,
  useSidebarExpanded,
  useSidebarExpandedSet,
  useSidebarFilter,
  useSidebarGroups,
  type GroupCopy,
  type SidebarFilter,
  type TreeContainer,
} from '@/shell';
import { Avatar, Button, CountBadge, Menu, StatusMark, agentStatus, cn, personStatus } from '@/ui';
import { DEFAULT_MASCOT } from '@/ui/mascots';
import { channelTitle, dmPeer, isDirect, sortChannels, sortDirect } from './format';
import { useChannels, useDirectory, useLookup } from './hooks';
import { useReminderSummary } from './reminders/hooks';
import { openChatDialog } from './store';
import type { ChannelSummary } from './types';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

function useActiveChannelId(): string | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const m = /^\/chat\/([0-9a-f-]{36})/i.exec(pathname);
  return m?.[1] ?? null;
}

function Label({ text, unread }: { text: string; unread: boolean }) {
  return <span className={cn(unread && 'font-semibold text-sidebar-ink')}>{text}</span>;
}

/** how many rows a list shows before "+N more": keeps the DM and agent headers in view at 900 px */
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

const EMPTY: Partial<Record<SidebarFilter, () => string>> = {
  unread: () => t('empty.unread'),
  mentions: () => t('empty.mentions'),
};

function EmptyFilter({ filter }: { filter: SidebarFilter }) {
  const [, setFilter] = useSidebarFilter();
  return (
    <div className="flex flex-col items-center gap-2 px-3 pt-4 pb-2 text-center">
      <img src={DEFAULT_MASCOT} alt="" draggable={false} className="h-10 w-auto select-none" />
      <p className="text-sm text-balance text-sidebar-fg">{EMPTY[filter]?.()}</p>
      <button type="button" onClick={() => setFilter('all')} className="rounded-md px-2 py-0.5 text-sm text-sidebar-muted underline underline-offset-2 hover:text-sidebar-ink">
        {t('showAll')}
      </button>
    </div>
  );
}

/**
 * "Unread" pinned above the channels: every conversation with something new, so an unread DM
 * never hides below the fold of a long channel list. Hidden when everything is read.
 *
 * Under the "Unread" / "Mentions" filters this is the whole list: it shows an empty state when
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
      <SidebarHeading>{filter === 'mentions' ? t('mentions') : t('unread')}</SidebarHeading>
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

/** PLQ-498: "People": everyone in the org, people and agents, with a "Message" button each */
export function PeopleSection() {
  const active = useRouterState({ select: (s) => s.location.pathname === '/chat/people' });
  return (
    <div className="space-y-px">
      <SidebarLink to="/chat/people" active={active} icon={<Contact />} label={t('people')} />
    </div>
  );
}

/** "+" on the "Channels" heading */
function AddChannelMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      align="end"
      items={[
        { label: t('createChannel'), icon: <Hash />, onSelect: () => openChatDialog('create-channel') },
        ...moduleMenuItems('channel.create').map((it) => ({ label: it.label, icon: it.icon ? <it.icon /> : undefined, onSelect: () => void navigate({ to: it.to }) })),
        { label: t('browseChannels'), icon: <Search />, onSelect: () => openChatDialog('browse-channels') },
        { label: t('reminders'), icon: <BellRing />, onSelect: () => void navigate({ to: '/chat/reminders' }) },
      ]}
      trigger={(p) => (
        <Button
          {...p}
          tabIndex={-1}
          variant="ghost"
          size="icon-sm"
          aria-label={t('addChannel')}
          title={t('addChannel')}
          className="size-6 text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-ink"
        >
          <Plus className="size-3.5" />
        </Button>
      )}
    />
  );
}

/** idea U8: channel categories: the copy of the shared group tree */
const CATEGORY_COPY: GroupCopy = {
  get moveTo() {
    return t('category.moveTo');
  },
  get none() {
    return t('category.none');
  },
  get create() {
    return t('category.create');
  },
  get remove() {
    return t('category.remove');
  },
  removed: (name) => t('category.removed', { name }),
  get reset() {
    return t('category.reset');
  },
  get publish() {
    return t('category.publish');
  },
  get unpublish() {
    return t('category.unpublish');
  },
  get published() {
    return t('category.published');
  },
  get emptyHint() {
    return t('category.emptyHint');
  },
};

/** "2 unread" (screen readers: the badge of a collapsed category) */
export function unreadChannelsLabel(n: number): string {
  return t('unreadChannels', { count: n });
}

/**
 * "Channels" with the person's categories (idea U8): each category is a collapsible group with its own
 * "+N more", a collapsed one shows how many of its channels are unread. Channels outside every
 * category stay under "Channels". Unread channels live in "Unread" above, whatever their category.
 */
export function ChannelsSection() {
  const { channels: all, isLoading } = useVisibleChannels();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const reminders = useReminderSummary().data;
  const onReminders = useRouterState({ select: (s) => s.location.pathname === '/chat/reminders' });
  const sg = useSidebarGroups('channels');
  const actions = useGroupActions(sg, CATEGORY_COPY);
  const [isExpanded, toggleExpanded] = useSidebarExpandedSet('chat.category');
  const [restExpanded, toggleRest] = useSidebarExpanded('chat.channels');

  const arranged = useMemo(() => arrangeGroups(all, sg.groups, (c) => c.id), [all, sg.groups]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);

  // what each group lists: read channels (unread ones are pinned above), cut to "+N more"
  const blocks = [
    ...arranged.groups.map(({ group, members }) => ({ id: group.id, kind: 'custom' as const, group, members, expanded: isExpanded(group.id), toggle: () => toggleExpanded(group.id) })),
    { id: REST_GROUP, kind: 'rest' as const, group: null, members: arranged.rest, expanded: restExpanded, toggle: toggleRest },
  ].map((b) => {
    const read = b.members.filter((c) => !isUnread(c, active));
    const cut = b.expanded ? { shown: read, hidden: 0 } : collapseList(read, LIST_LIMIT, (c) => c.id === active);
    return { ...b, ...cut, unread: b.members.length - read.length, collapsed: sg.isCollapsed(b.id) };
  });
  const containers: TreeContainer[] = blocks.map((b) => ({ id: b.id, kind: b.kind, collapsed: b.collapsed, ids: b.collapsed ? [] : b.shown.map((c) => c.id) }));
  const rest = blocks[blocks.length - 1]!;
  const showReminders = (reminders?.due ?? 0) > 0 || onReminders;
  const open = (id: string) => void navigate({ to: '/chat/$channelId', params: { channelId: id } });

  const row = (c: ChannelSummary, groupId: string, kind: 'custom' | 'rest') => (
    <SidebarTreeItem
      key={c.id}
      id={c.id}
      groupId={groupId}
      kind={kind}
      name={c.name}
      active={c.id === active}
      icon={c.kind === 'private' ? <Lock /> : <Hash />}
      label={<Label text={c.name} unread={false} />}
      muted={c.id !== active}
      onOpen={() => open(c.id)}
      menu={actions.itemMenu(c.id, [{ label: t('open'), icon: <Hash />, onSelect: () => open(c.id) }])}
      {...(kind === 'custom' ? { onMove: (delta: -1 | 1) => sg.setGroups((cur) => nudgeItem(cur, c.id, delta)) } : {})}
    />
  );

  return (
    <div>
      <SidebarTree
        label={t('channels')}
        groups={sg.groups}
        onGroupsChange={(next) => sg.setGroups(next)}
        containers={containers}
        renderOverlay={(drag) =>
          drag.type === 'item' ? (
            <SidebarTreeOverlay icon={byId.get(drag.id)?.kind === 'private' ? <Lock /> : <Hash />} label={byId.get(drag.id)?.name ?? ''} />
          ) : (
            <SidebarTreeOverlay label={sg.groups.find((g) => g.id === drag.id)?.name ?? ''} heading />
          )
        }
      >
        {(order, dragging) =>
          blocks.map((b) => {
            const ids = order(b.id);
            const items = ids.map((id) => byId.get(id)).filter((c): c is ChannelSummary => !!c);
            const isRest = b.kind === 'rest';
            return (
              <SidebarTreeGroup
                key={b.id}
                id={b.id}
                kind={b.kind}
                name={isRest ? t('channels') : b.group!.name}
                collapsed={b.collapsed}
                onCollapsedChange={(v) => sg.setCollapsed(b.id, v)}
                badge={b.unread}
                badgeLabel={unreadChannelsLabel(b.unread)}
                ids={ids}
                dragging={!!dragging}
                emptyHint={CATEGORY_COPY.emptyHint}
                menu={isRest ? actions.layoutMenu() : actions.groupMenu(b.group!)}
                {...(isRest
                  ? { action: <AddChannelMenu /> }
                  : {
                      renaming: actions.renaming === b.id,
                      onRename: actions.rename(b.id),
                      onStartRename: () => actions.setRenaming(b.id),
                      onMove: actions.move(b.id),
                    })}
              >
                {isRest && isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">{t('loading')}</p>}
                {items.map((c) => row(c, b.id, b.kind))}
                {!dragging && <SidebarTreeMore hidden={b.hidden} expanded={b.expanded} onToggle={b.toggle} />}
              </SidebarTreeGroup>
            );
          })
        }
      </SidebarTree>
      <div className="mt-px space-y-px">
        {(rest.collapsed || rest.hidden === 0 || rest.expanded) && <SidebarItem icon={<Search />} label={t('browseChannels')} muted onClick={() => openChatDialog('browse-channels')} />}
        {showReminders && (
          <SidebarItem
            active={onReminders}
            icon={<BellRing />}
            label={<Label text={t('reminders')} unread={(reminders?.due ?? 0) > 0 && !onReminders} />}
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
    return <Avatar name={a?.name ?? t('agent')} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="xs" />;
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

/** "Messages": every DM; under "DM" all of them uncollapsed, under "Agents" only conversations with agents. */
export function DirectMessagesSection() {
  const { user } = useSession();
  const { dms: every } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const [filter] = useSidebarFilter();
  const [expandedPref, toggle] = useSidebarExpanded('chat.dms');
  // a filter shows every match: "+N more" is only for the full sidebar
  const expanded = expandedPref || filter !== 'all';
  const all = useMemo(() => (filter === 'agents' ? every.filter((c) => isAgentDm(c, user.id)) : every), [every, filter, user.id]);
  // unread conversations live in "Unread" above
  const dms = useMemo(() => all.filter((c) => !isUnread(c, active)), [all, active]);
  const { shown, hidden } = expanded ? { shown: dms, hidden: 0 } : collapseList(dms, LIST_LIMIT, (c) => c.id === active);
  return (
    <div>
      <SidebarHeading action={<SidebarAddButton label={t('newMessage')} onClick={() => openChatDialog('new-dm')} />}>{t('messages')}</SidebarHeading>
      <div className="space-y-px">
        {all.length === 0 && (
          <button type="button" onClick={() => openChatDialog('new-dm')} className="px-2 py-1 text-left text-sm text-sidebar-muted hover:text-sidebar-fg">
            {filter === 'agents' ? t('writeToAgent') : t('writeToAnyone')}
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
        {all.length > 0 && dms.length === 0 && <p className="px-2 py-[3px] text-sm text-sidebar-muted">{t('newAbove')}</p>}
        {filter === 'all' && <SidebarMore hidden={hidden} expanded={expanded} onToggle={toggle} />}
      </div>
    </div>
  );
}
