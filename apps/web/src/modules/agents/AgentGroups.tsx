import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Bot, ChevronRight, Ellipsis, FolderPlus, ShieldCheck, Sparkles } from 'lucide-react';
import type { SidebarGroup } from '@hive/contracts';
import { REST_GROUP, arrangeGroups, compareText, moveGroup, moveItem, nudgeItem, pinAgentMenuItem, useGroupActions, usePinnedAgents, useSidebarGroups, type GroupCopy } from '@/shell';
import { Badge, Button, Collapse, CountBadge, Menu, SectionToolbar, StatusText, agentStatus, cn, type MenuItem } from '@/ui';
import { AgentAvatar, AgentStatusBadge } from './components';
import { PERMISSIONS, relativeTime } from './format';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

/**
 * Idea U8 on Agents → Overview (D59): every agent in the person's groups, under an automatic
 * "Working now" group, with the ungrouped ones last. The layout is the saved per-person one
 * (`useSidebarGroups('agents')`, `/api/sidebar-layouts/agents`), collapsed groups included.
 *
 * Cards are dragged between groups and reordered with the mouse or a finger (@dnd-kit); from the
 * keyboard the card menu (⋯, right click, Shift+F10) moves a card to another group and Alt+arrows
 * move it inside its group. Group headings: Enter / Space folds, F2 renames, Alt+↑/↓ reorders.
 */

/** the automatic group on top: agents running right now (they leave their own group while they work) */
export const WORKING_GROUP = '__working';

const ITEM = 'i:';
const GROUP = 'g:';

type Kind = 'custom' | 'rest' | 'auto';

interface DragData {
  type: 'item' | 'group';
  groupId: string;
  kind: Kind;
  itemId?: string;
  collapsed?: boolean;
  /** no cards rendered (collapsed or empty): the heading is the drop target */
  empty?: boolean;
}

const ORDER: Record<AgentDetails['status'], number> = { blocked: 0, working: 1, done: 2, idle: 3 };

export const GROUP_COPY: GroupCopy = {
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

interface Block {
  id: string;
  kind: Kind;
  name: string;
  group: SidebarGroup | null;
  members: AgentDetails[];
  collapsed: boolean;
  waiting: number;
}

/** Splits the agents into the blocks shown top to bottom: Working now, the person's groups, the rest. */
export function agentBlocks(
  agents: readonly AgentDetails[],
  groups: readonly SidebarGroup[],
  opts: { pending: ReadonlyMap<string, number>; isCollapsed: (id: string) => boolean; query?: string },
): Block[] {
  const q = opts.query?.trim().toLowerCase() ?? '';
  const match = (a: AgentDetails) => !q || [a.name, a.role, a.description, ...a.traits].some((s) => s.toLowerCase().includes(q));
  const sorted = [...agents].sort((a, b) => ORDER[a.status] - ORDER[b.status] || compareText(a.name, b.name));
  const arranged = arrangeGroups(sorted, groups, (a) => a.id);
  const idle = (list: AgentDetails[]) => list.filter((a) => a.status !== 'working' && match(a));
  const working = sorted.filter((a) => a.status === 'working' && match(a));
  const waiting = (list: AgentDetails[]) => list.filter((a) => a.status === 'blocked' || (opts.pending.get(a.id) ?? 0) > 0).length;
  const blocks = [
    ...(working.length ? [{ id: WORKING_GROUP, kind: 'auto' as const, name: t('sidebar.workingNow'), group: null, members: working }] : []),
    ...arranged.groups.map(({ group, members }) => ({ id: group.id, kind: 'custom' as const, name: group.name, group, members: idle(members) })),
    { id: REST_GROUP, kind: 'rest' as const, name: groups.length ? t('sidebar.otherAgents') : t('sidebar.allAgents'), group: null, members: idle(arranged.rest) },
  ];
  // while searching, a group without a match is noise
  return blocks.filter((b) => !q || b.members.length > 0).map((b) => ({ ...b, collapsed: opts.isCollapsed(b.id), waiting: waiting(b.members) }));
}

type Lists = Record<string, string[]>;
type ItemPlace = NonNullable<Parameters<typeof moveItem>[3]>;

export interface AgentGroupsProps {
  agents: AgentDetails[];
  pending: ReadonlyMap<string, number>;
  query: string;
  /** set: the toolbar shows the search field (the page owns the text) */
  onQueryChange?: (query: string) => void;
  /** shown above the groups in the scrolling list (the approvals waiting for me) */
  lead?: ReactNode;
  /** shown instead of the groups when the search matches nothing */
  noMatch?: ReactNode;
}

export function AgentGroups({ agents, pending, query, onQueryChange, lead, noMatch }: AgentGroupsProps) {
  const navigate = useNavigate();
  const sg = useSidebarGroups('agents');
  const actions = useGroupActions(sg, GROUP_COPY);
  // D71: "Pin to sidebar" puts the agent's mascot tile at the top of the chat sidebar
  const pins = usePinnedAgents();
  const { groups } = sg;
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }));
  const [lists, setLists] = useState<Lists | null>(null);
  const [active, setActive] = useState<{ type: 'item' | 'group'; id: string } | null>(null);

  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const blocks = useMemo(() => agentBlocks(agents, groups, { pending, isCollapsed: sg.isCollapsed, query }), [agents, groups, pending, sg.isCollapsed, query]);
  const containers = new Map(blocks.map((b) => [b.id, b]));
  const base = (): Lists => Object.fromEntries(blocks.map((b) => [b.id, b.collapsed ? [] : b.members.map((a) => a.id)]));
  const order = (id: string) => lists?.[id] ?? (containers.get(id)?.collapsed ? [] : (containers.get(id)?.members.map((a) => a.id) ?? []));
  const containerOf = (itemId: string, from: Lists) => Object.keys(from).find((k) => from[k]!.includes(itemId)) ?? null;
  const open = (id: string) => void navigate({ to: '/agents/$agentId', params: { agentId: id } });
  const nameOf = (id: string) => byId.get(id)?.name ?? '';
  const groupName = (id: string) => containers.get(id)?.name ?? '';

  // a dragged group only lands among the other groups; a card anywhere but the automatic group
  const collision: CollisionDetection = (args) => {
    const data = args.active.data.current as DragData | undefined;
    const droppableContainers = args.droppableContainers.filter((c) => {
      const d = c.data.current as DragData | undefined;
      if (!d) return false;
      if (data?.type === 'group') return d.type === 'group' && d.kind === 'custom';
      // an open group with cards is covered by its cards; its (tall) box would swallow the drop
      if (d.type === 'group' && !d.empty) return false;
      return d.kind !== 'auto';
    });
    const within = pointerWithin({ ...args, droppableContainers });
    return within.length ? within : closestCenter({ ...args, droppableContainers });
  };

  const onDragStart = ({ active: a }: DragStartEvent) => {
    const d = a.data.current as DragData;
    setActive(d.type === 'item' ? { type: 'item', id: d.itemId! } : { type: 'group', id: d.groupId });
    setLists(base());
  };

  const onDragOver = ({ active: a, over }: DragOverEvent) => {
    const d = a.data.current as DragData | undefined;
    const o = over?.data.current as DragData | undefined;
    if (!d || d.type !== 'item' || !o || o.kind === 'auto') return;
    setLists((prev) => {
      const cur = prev ?? base();
      const from = containerOf(d.itemId!, cur);
      const to = o.groupId;
      // a collapsed group only lights up; its cards are not rendered
      if (!from || from === to || (o.type === 'group' && o.collapsed) || !(to in cur)) return cur;
      const target = cur[to]!.filter((id) => id !== d.itemId);
      const overIndex = o.type === 'item' ? target.indexOf(o.itemId!) : target.length;
      target.splice(overIndex < 0 ? target.length : overIndex, 0, d.itemId!);
      return { ...cur, [from]: cur[from]!.filter((id) => id !== d.itemId), [to]: target };
    });
  };

  const reset = () => {
    setActive(null);
    setLists(null);
  };

  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    const d = a.data.current as DragData | undefined;
    const o = over?.data.current as DragData | undefined;
    const cur = lists ?? base();
    reset();
    if (!d || !o) return;
    if (d.type === 'group') {
      if (o.kind !== 'custom' || o.groupId === d.groupId) return;
      const index = groups.findIndex((g) => g.id === o.groupId);
      if (index >= 0) sg.setGroups(moveGroup(groups, d.groupId, index));
      return;
    }
    const itemId = d.itemId!;
    if (o.kind === 'auto') return;
    let to = o.groupId;
    let place: ItemPlace = 'end';
    if (!(o.type === 'group' && o.collapsed)) {
      to = containerOf(itemId, cur) ?? to;
      let list = cur[to] ?? [];
      if (o.type === 'item' && o.itemId !== itemId && list.includes(o.itemId!)) list = arrayMove(list, list.indexOf(itemId), list.indexOf(o.itemId!));
      const pos = list.indexOf(itemId);
      const next = list[pos + 1];
      const prev = list[pos - 1];
      place = next ? { before: next } : prev ? { after: prev } : place;
    }
    const kind = containers.get(to)?.kind;
    if (kind === 'auto' || kind === undefined) return;
    const target = kind === 'rest' ? null : to;
    if (target === null && !groups.some((g) => g.items.includes(itemId))) return;
    sg.setGroups(moveItem(groups, itemId, target, place));
  };

  // screen readers hear names, not internal ids
  const announcements: Announcements = {
    onDragStart: ({ active: a }) => {
      const d = a.data.current as DragData;
      return d.type === 'group' ? t('group.dnd.pickedGroup', { name: groupName(d.groupId) }) : t('group.dnd.picked', { name: nameOf(d.itemId!) });
    },
    onDragOver: ({ active: a, over }) => {
      const d = a.data.current as DragData;
      const o = over?.data.current as DragData | undefined;
      if (d.type !== 'item' || !o) return undefined;
      return t('group.dnd.over', { name: nameOf(d.itemId!), group: groupName(o.groupId) });
    },
    onDragEnd: ({ active: a, over }) => {
      const d = a.data.current as DragData;
      const o = over?.data.current as DragData | undefined;
      if (d.type === 'group') return t('group.dnd.droppedGroup', { name: groupName(d.groupId) });
      return o ? t('group.dnd.dropped', { name: nameOf(d.itemId!), group: groupName(o.groupId) }) : t('group.dnd.cancelled', { name: nameOf(d.itemId!) });
    },
    onDragCancel: ({ active: a }) => {
      const d = a.data.current as DragData;
      return t('group.dnd.cancelled', { name: d.type === 'group' ? groupName(d.groupId) : nameOf(d.itemId!) });
    },
  };

  const layoutMenu = actions.layoutMenu();
  const draggedAgent = active?.type === 'item' ? byId.get(active.id) : undefined;

  return (
    <>
      <SectionToolbar
        {...(onQueryChange ? { search: { value: query, onChange: onQueryChange, placeholder: t('list.search'), label: t('list.searchLabel') } } : {})}
        actions={
          <>
            <Button icon={<FolderPlus className="size-4" />} onClick={() => actions.create()}>
              {t('group.create')}
            </Button>
            {layoutMenu.length > 1 && (
              <Menu
                align="end"
                items={layoutMenu.slice(1).filter((it, i) => i > 0 || it.type !== 'separator')}
                trigger={(p) => (
                  <Button {...p} size="icon" variant="ghost" aria-label={t('group.layout')} title={t('group.layout')}>
                    <Ellipsis className="size-4" />
                  </Button>
                )}
              />
            )}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
          {lead}
          <section aria-label={t('group.label')} className="space-y-4">
            {query.trim() && blocks.length === 0 ? (
              noMatch
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={collision}
                measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                onDragStart={onDragStart}
                onDragOver={onDragOver}
                onDragEnd={onDragEnd}
                onDragCancel={reset}
                accessibility={{ announcements, screenReaderInstructions: { draggable: t('group.dragHelp') } }}
              >
                <div className="space-y-5" data-dragging={active ? active.type : undefined}>
                  <SortableContext items={groups.map((g) => GROUP + g.id)} strategy={verticalListSortingStrategy}>
                    {blocks.map((b) => {
                      // with groups, an empty "Other agents" only matters as a drop target while dragging
                      if (b.kind === 'rest' && b.members.length === 0 && groups.length > 0 && !active) return null;
                      const ids = order(b.id);
                      const items = ids.map((id) => byId.get(id)).filter((a): a is AgentDetails => !!a);
                      return (
                        <GroupSection
                          key={b.id}
                          block={b}
                          ids={ids}
                          dragging={active?.type === 'item'}
                          onCollapsedChange={(v) => sg.setCollapsed(b.id, v)}
                          {...(b.kind === 'custom'
                            ? {
                                menu: actions.groupMenu(b.group!),
                                renaming: actions.renaming === b.id,
                                onRename: actions.rename(b.id),
                                onStartRename: () => actions.setRenaming(b.id),
                                onMove: actions.move(b.id),
                              }
                            : b.kind === 'rest'
                              ? { menu: layoutMenu }
                              : {})}
                        >
                          {b.collapsed
                            ? // folding away (Collapse keeps it mounted while it moves): still cards, not drop targets
                              b.members.map((agent) => (
                                <li key={agent.id} className="min-w-0">
                                  <AgentCard agent={agent} pending={pending.get(agent.id) ?? 0} />
                                </li>
                              ))
                            : items.map((agent) => (
                                <SortableAgentCard
                                  key={agent.id}
                                  agent={agent}
                                  groupId={b.id}
                                  kind={b.kind}
                                  pending={pending.get(agent.id) ?? 0}
                                  onOpen={() => open(agent.id)}
                                  menu={actions.itemMenu(agent.id, [{ label: t('open'), icon: <Bot />, onSelect: () => open(agent.id) }, pinAgentMenuItem(pins, agent.id)])}
                                  {...(b.kind === 'custom' ? { onMove: (delta: -1 | 1) => sg.setGroups((cur) => nudgeItem(cur, agent.id, delta)) } : {})}
                                />
                              ))}
                        </GroupSection>
                      );
                    })}
                  </SortableContext>
                </div>
                <DragOverlay dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }}>
                  {draggedAgent ? (
                    <div className="w-72 cursor-grabbing rounded-xl shadow-pop">
                      <AgentCard agent={draggedAgent} pending={pending.get(draggedAgent.id) ?? 0} />
                    </div>
                  ) : active?.type === 'group' ? (
                    <div className="flex h-control-sm w-60 cursor-grabbing items-center gap-1.5 rounded-lg border border-border bg-surface px-2 text-sm font-semibold text-fg uppercase shadow-pop">
                      <ChevronRight aria-hidden className="size-4 rotate-90 text-subtle" />
                      <span className="min-w-0 truncate">{groupName(active.id)}</span>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

// ---- group -------------------------------------------------------------------------------------

interface GroupSectionProps {
  block: Block;
  ids: string[];
  dragging: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  menu?: MenuItem[];
  renaming?: boolean;
  onRename?: (name: string | null) => void;
  onStartRename?: () => void;
  onMove?: (delta: -1 | 1) => void;
  children: ReactNode;
}

function GroupSection({ block, ids, dragging, onCollapsedChange, menu, renaming, onRename, onStartRename, onMove, children }: GroupSectionProps) {
  const { id, kind, name, collapsed, waiting, members } = block;
  const bodyId = useId();
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const empty = collapsed || ids.length === 0;
  const data: DragData = { type: 'group', groupId: id, kind, collapsed, empty };
  const { setNodeRef, listeners, transform, transition, isDragging, isOver, active } = useSortable({
    id: GROUP + id,
    data,
    disabled: { draggable: kind !== 'custom' || !!renaming, droppable: false },
  });
  const cardDrag = (active?.data.current as DragData | undefined)?.type === 'item';
  const count = kind === 'auto' ? t('sidebar.workingCount', { count: members.length }) : t('group.agents', { count: members.length });
  const label = [name, count, collapsed && waiting > 0 ? t('sidebar.waiting', { count: waiting }) : null].filter(Boolean).join(', ');

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault();
      menuButton.current?.click();
    } else if (e.key === 'F2' && onStartRename) {
      e.preventDefault();
      onStartRename();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && onMove) {
      e.preventDefault();
      onMove(e.key === 'ArrowUp' ? -1 : 1);
      const self = e.currentTarget;
      requestAnimationFrame(() => self.focus());
    }
  };

  return (
    <section ref={setNodeRef} data-group={id} aria-label={name} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn(isDragging && 'opacity-40')}>
      <div
        {...(kind === 'custom' && !renaming ? listeners : {})}
        onContextMenu={(e) => {
          if (!menu?.length) return;
          e.preventDefault();
          menuButton.current?.click();
        }}
        className={cn(
          'group/head flex min-h-control-sm items-center gap-1 rounded-lg pr-1 transition-colors select-none pointer-coarse:min-h-control-md',
          cardDrag && isOver && kind !== 'auto' && 'bg-surface-2 ring-1 ring-accent/60',
          kind === 'custom' && !renaming && 'cursor-grab active:cursor-grabbing',
        )}
      >
        {renaming && onRename ? (
          <RenameInput initial={name} onDone={onRename} />
        ) : (
          <h2 className="min-w-0 flex-1">
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-controls={bodyId}
              aria-label={label}
              onClick={() => onCollapsedChange(!collapsed)}
              onKeyDown={onKeyDown}
              className="flex min-h-control-sm max-w-full items-center gap-1.5 rounded-lg px-1 text-left text-sm font-semibold text-muted uppercase outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-control-md"
            >
              <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-subtle transition-transform duration-150 motion-reduce:transition-none', !collapsed && 'rotate-90')} />
              <span className="min-w-0 truncate">{name}</span>
              <span aria-hidden className="shrink-0 font-normal text-subtle normal-case tabular-nums">
                {members.length}
              </span>
              {collapsed && waiting > 0 && (
                <span aria-hidden>
                  <CountBadge count={waiting} />
                </span>
              )}
            </button>
          </h2>
        )}
        {menu && menu.length > 0 && !renaming && (
          <span onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
            <Menu
              align="end"
              items={menu}
              trigger={(p) => (
                <Button
                  {...p}
                  ref={(el) => {
                    p.ref(el);
                    menuButton.current = el;
                  }}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('group.options', { name })}
                  title={t('group.options', { name })}
                  className="text-muted"
                >
                  <Ellipsis className="size-4" />
                </Button>
              )}
            />
          </span>
        )}
      </div>
      <Collapse open={!collapsed} id={bodyId}>
        <div className="pt-2">
          <SortableContext items={ids.map((i) => ITEM + i)} strategy={rectSortingStrategy}>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</ul>
            {!collapsed && ids.length === 0 && kind === 'custom' && (
              <p className={cn('rounded-xl border border-dashed px-4 py-6 text-center text-sm transition-colors', dragging ? 'border-accent/60 text-fg' : 'border-border text-muted')}>
                {t('group.emptyHint')}
              </p>
            )}
          </SortableContext>
        </div>
      </Collapse>
    </section>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <input
      autoFocus
      aria-label={t('group.name')}
      maxLength={40}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(value.trim() || null);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(value.trim() || null)}
      className="h-control-sm max-w-xs min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 text-sm font-semibold text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent/25 pointer-coarse:h-control-md"
    />
  );
}

// ---- card --------------------------------------------------------------------------------------

interface SortableAgentCardProps {
  agent: AgentDetails;
  groupId: string;
  kind: Kind;
  pending: number;
  onOpen: () => void;
  menu: MenuItem[];
  onMove?: (delta: -1 | 1) => void;
}

function SortableAgentCard({ agent, groupId, kind, pending, onOpen, menu, onMove }: SortableAgentCardProps) {
  const data: DragData = { type: 'item', groupId, kind, itemId: agent.id };
  const { setNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: ITEM + agent.id, data });
  return (
    <li ref={setNodeRef} data-item={agent.id} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn('min-w-0', isDragging && 'opacity-30')} {...listeners}>
      <AgentCard agent={agent} pending={pending} onOpen={onOpen} menu={menu} describedBy={attributes['aria-describedby']} {...(onMove ? { onMove } : {})} />
    </li>
  );
}

/** One agent on the overview: the whole card opens it; ⋯ (or Shift+F10) has "Move to a group". */
export function AgentCard({
  agent,
  pending = 0,
  onOpen,
  menu,
  onMove,
  describedBy,
}: {
  agent: AgentDetails;
  pending?: number;
  onOpen?: () => void;
  menu?: MenuItem[];
  onMove?: (delta: -1 | 1) => void;
  /** the drag instructions for screen readers */
  describedBy?: string;
}) {
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const status = agentStatus(agent);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault();
      menuButton.current?.click();
    } else if (e.altKey && onMove && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      onMove(e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1);
      const self = e.currentTarget;
      requestAnimationFrame(() => self.focus());
    }
  };

  return (
    <article
      onContextMenu={(e) => {
        if (!menu?.length) return;
        e.preventDefault();
        menuButton.current?.click();
      }}
      className="group relative flex h-full flex-col gap-3 rounded-xl border border-border-faint bg-surface p-4 text-left transition-colors hover:border-border hover:bg-hover"
    >
      <div className="flex items-start gap-3">
        <AgentAvatar agent={agent} size="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold">
            <button
              type="button"
              onClick={onOpen}
              onKeyDown={onKeyDown}
              aria-describedby={describedBy}
              className="max-w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-accent/40"
            >
              {agent.name}
            </button>
          </h3>
          <p className="line-clamp-2 text-sm text-muted">{agent.role || agent.description || t('list.noRole')}</p>
          {status && (
            <p className="mt-1 flex text-sm text-fg">
              <StatusText status={status} />
            </p>
          )}
        </div>
        <div className="relative z-10 flex shrink-0 items-center gap-1">
          {pending > 0 && <CountBadge count={pending} />}
          <AgentStatusBadge status={agent.status} />
          {menu && menu.length > 0 && (
            <span onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
              <Menu
                align="end"
                items={menu}
                trigger={(p) => (
                  <Button
                    {...p}
                    ref={(el) => {
                      p.ref(el);
                      menuButton.current = el;
                    }}
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('group.options', { name: agent.name })}
                    title={t('group.options', { name: agent.name })}
                    className="-my-1 -mr-2 text-muted"
                  >
                    <Ellipsis className="size-4" />
                  </Button>
                )}
              />
            </span>
          )}
        </div>
      </div>
      {agent.traits.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {agent.traits.slice(0, 4).map((trait) => (
            <Badge key={trait}>{trait}</Badge>
          ))}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="size-3.5" />
          {agent.model}
        </span>
        <span className="inline-flex items-center gap-1">
          <ShieldCheck className="size-3.5" />
          {PERMISSIONS[agent.permissions].label}
        </span>
        {agent.skills.length > 0 && <span>{agent.skills.length} skill(i)</span>}
        {agent.source === 'marketplace' && <Badge>Marketplace</Badge>}
        <span className="ml-auto">{agent.lastRunAt ? t('list.lastRun', { when: relativeTime(agent.lastRunAt) }) : t('list.neverRan')}</span>
      </div>
    </article>
  );
}
