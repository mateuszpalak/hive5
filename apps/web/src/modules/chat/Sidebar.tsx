import { useMemo, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { BellRing, Hash, Lock, MessagesSquare, Plus, Search } from 'lucide-react';
import {
  arrangeGroups,
  collapseList,
  moduleMenuItems,
  pinAgentMenuItem,
  nudgeItem,
  REST_GROUP,
  SidebarAddButton,
  SidebarHeading,
  SidebarItem,
  SidebarMore,
  SidebarTree,
  SidebarTreeGroup,
  SidebarTreeItem,
  SidebarTreeMore,
  SidebarTreeOverlay,
  useGroupActions,
  usePinnedAgents,
  useSession,
  useSidebarExpanded,
  useSidebarExpandedSet,
  useSidebarFilter,
  useSidebarGroups,
  type GroupCopy,
  type SidebarFilter,
  type TreeContainer,
} from '@/shell';
import { Button, Menu, cn, type MenuItem } from '@/ui';
import { channelTitle, dmPeer, isDirect, sortChannels, sortDirect } from './format';
import { useChannels, useLookup } from './hooks';
import { ConversationList, ConversationRow, RowBadge } from './sidebar-rows';
import { PinnedAgentsSection, useAgentTiles } from './PinnedAgents';
import { openChatDialog } from './store';
import type { ChannelSummary } from './types';
import { RowHintMark, rowHint } from './row-hint';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

export function useActiveChannelId(): string | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const m = /^\/chat\/([0-9a-f-]{36})/i.exec(pathname);
  return m?.[1] ?? null;
}

export function Label({ text, unread }: { text: string; unread: boolean }) {
  return <span className={cn(unread && 'font-semibold text-sidebar-ink')}>{text}</span>;
}

export const LIST_LIMIT = 5;

export const isUnread = (c: ChannelSummary, active: string | null) => c.id !== active && (c.unread > 0 || c.mentions > 0);
const isAgentDm = (c: ChannelSummary, me: string) => dmPeer(c, me)?.kind === 'agent';

function inScope(c: ChannelSummary, filter: SidebarFilter, me: string): boolean {
  if (filter === 'dm') return isDirect(c);
  if (filter === 'agents') return isAgentDm(c, me);
  if (filter === 'mentions') return c.mentions > 0;
  return true;
}

export function useVisibleChannels() {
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
      <span aria-hidden className="grid size-10 place-items-center rounded-lg bg-raised text-muted">
        <MessagesSquare className="size-5" strokeWidth={1.7} />
      </span>
      <p className="text-sm text-balance text-sidebar-fg">{EMPTY[filter]?.()}</p>
      <button type="button" onClick={() => setFilter('all')} className="rounded-md px-2 py-0.5 text-sm text-sidebar-muted underline underline-offset-2 hover:text-sidebar-ink">
        {t('showAll')}
      </button>
    </div>
  );
}

export function UnreadSection() {
  const { user } = useSession();
  const { channels, dms } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const [filter] = useSidebarFilter();
  const [opened, setOpened] = useState<string | null>(null);
  const agentDmMenu = useAgentDmMenu();
  const items = useMemo(() => {
    const list = [...dms, ...channels].filter((c) => inScope(c, filter, user.id) && (isUnread(c, active) || (c.id === active && c.id === opened)));
    const weight = (c: ChannelSummary) => (c.mentions > 0 ? 2 : isDirect(c) ? 1 : 0);
    return list.sort((a, b) => weight(b) - weight(a) || (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  }, [channels, dms, active, filter, opened, user.id]);
  if (filter !== 'unread' && filter !== 'mentions') return null;
  if (items.length === 0) return <EmptyFilter filter={filter} />;
  const heading = filter === 'mentions' ? t('mentions') : t('unread');
  return (
    <div>
      <SidebarHeading>{heading}</SidebarHeading>
      <ConversationList label={heading}>
        {items.map((c) => (
          <ConversationRow
            key={c.id}
            channel={c}
            me={user.id}
            title={channelTitle(c, user.id, lookup)}
            active={c.id === active}
            unread={isUnread(c, active)}
            menu={agentDmMenu(c)}
            onOpen={() => {
              setOpened(c.id);
              void navigate({ to: '/chat/$channelId', params: { channelId: c.id } });
            }}
          />
        ))}
      </ConversationList>
    </div>
  );
}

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

export function unreadChannelsLabel(n: number): string {
  return t('unreadChannels', { count: n });
}

function ChannelUnread({ channel }: { channel: ChannelSummary }) {
  return <RowBadge unread={channel.unread} mentions={channel.mentions} />;
}

export function ChannelsSection() {
  const { channels: all, isLoading } = useVisibleChannels();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const sg = useSidebarGroups('channels');
  const actions = useGroupActions(sg, CATEGORY_COPY);
  const [isExpanded, toggleExpanded] = useSidebarExpandedSet('chat.category');
  const [restExpanded, toggleRest] = useSidebarExpanded('chat.channels');

  const arranged = useMemo(() => arrangeGroups(all, sg.groups, (c) => c.id), [all, sg.groups]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);

  const blocks = [
    ...arranged.groups.map(({ group, members }) => ({ id: group.id, kind: 'custom' as const, group, members, expanded: isExpanded(group.id), toggle: () => toggleExpanded(group.id) })),
    { id: REST_GROUP, kind: 'rest' as const, group: null, members: arranged.rest, expanded: restExpanded, toggle: toggleRest },
  ].map((b) => {
    const cut = b.expanded ? { shown: b.members, hidden: 0 } : collapseList(b.members, LIST_LIMIT, (c) => c.id === active || isUnread(c, active));
    return { ...b, ...cut, unread: b.members.filter((c) => isUnread(c, active)).length, collapsed: sg.isCollapsed(b.id) };
  });
  const containers: TreeContainer[] = blocks.map((b) => ({ id: b.id, kind: b.kind, collapsed: b.collapsed, ids: b.collapsed ? [] : b.shown.map((c) => c.id) }));
  const rest = blocks[blocks.length - 1]!;
  const open = (id: string) => void navigate({ to: '/chat/$channelId', params: { channelId: id } });

  const row = (c: ChannelSummary, groupId: string, kind: 'custom' | 'rest') => {
    const unread = isUnread(c, active);
    const hint = rowHint(null, c.lastMessageAt);
    const trailing = unread ? <ChannelUnread channel={c} /> : hint && <RowHintMark hint={hint} />;
    return (
      <SidebarTreeItem
        key={c.id}
        id={c.id}
        groupId={groupId}
        kind={kind}
        name={c.name}
        active={c.id === active}
        icon={c.kind === 'private' ? <Lock /> : <Hash />}
        label={<Label text={c.name} unread={unread} />}
        muted={c.id !== active && !unread}
        {...(trailing ? { trailing } : {})}
        onOpen={() => open(c.id)}
        menu={actions.itemMenu(c.id, [{ label: t('open'), icon: <Hash />, onSelect: () => open(c.id) }])}
        {...(kind === 'custom' ? { onMove: (delta: -1 | 1) => sg.setGroups((cur) => nudgeItem(cur, c.id, delta)) } : {})}
      />
    );
  };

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
      </div>
    </div>
  );
}

function useAgentDmMenu(): (c: ChannelSummary) => MenuItem[] | undefined {
  const { user } = useSession();
  const pins = usePinnedAgents();
  return (c) => {
    const peer = dmPeer(c, user.id);
    return peer?.kind === 'agent' ? [pinAgentMenuItem(pins, peer.id)] : undefined;
  };
}

export function PinnedAgentsBlock() {
  const { dms } = useVisibleChannels();
  const active = useActiveChannelId();
  return <PinnedAgentsSection dms={dms} activeId={active} />;
}

export function DirectMessagesSection() {
  const { user } = useSession();
  const { dms: every } = useVisibleChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const agentDmMenu = useAgentDmMenu();
  const { tiles } = useAgentTiles(every);
  const [filter] = useSidebarFilter();
  const [expandedPref, toggle] = useSidebarExpanded('chat.dms');
  const expanded = expandedPref || filter !== 'all';
  const all = useMemo(() => (filter === 'agents' ? every.filter((c) => isAgentDm(c, user.id)) : every), [every, filter, user.id]);
  const dms = useMemo(() => {
    const inTiles = new Set(tiles.flatMap((tile) => (tile.dm ? [tile.dm.id] : [])));
    return all.filter((c) => !inTiles.has(c.id));
  }, [all, tiles]);
  const { shown, hidden } = expanded ? { shown: dms, hidden: 0 } : collapseList(dms, LIST_LIMIT, (c) => c.id === active || isUnread(c, active));
  return (
    <div>
      <SidebarHeading action={<SidebarAddButton label={t('newMessage')} onClick={() => openChatDialog('new-dm')} />}>{t('messages')}</SidebarHeading>
      {all.length === 0 && (
        <button type="button" onClick={() => openChatDialog('new-dm')} className="min-h-control-md rounded-sm px-2 py-0.5 text-left text-sm text-muted hover:bg-selected hover:text-ink">
          {filter === 'agents' ? t('writeToAgent') : t('writeToAnyone')}
        </button>
      )}
      <ConversationList label={t('messages')}>
        {shown.map((c) => (
          <ConversationRow
            key={c.id}
            channel={c}
            me={user.id}
            title={channelTitle(c, user.id, lookup)}
            active={c.id === active}
            unread={isUnread(c, active)}
            menu={agentDmMenu(c)}
            onOpen={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
          />
        ))}
      </ConversationList>
      {filter === 'all' && <SidebarMore hidden={hidden} expanded={expanded} onToggle={toggle} />}
    </div>
  );
}
