import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Building2, ChevronDown, ChevronRight, Folder, FolderInput, FolderMinus, FolderPlus, MoveDown, MoveUp, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import type { SidebarGroup } from '@hive/contracts';
import { Collapse, CountBadge, RenameInput, RowMenu, TreeRow, cn, handleTreeRowKey, rowMenuOpen, toast, useRowMenu, type MenuItem } from '@/ui';
import { createGroup, deleteGroup, moveGroup, moveItem, newGroupId, renameGroup, type ItemPlace, type SidebarGroupsApi } from './sidebar-groups';
import { shellMessages } from './messages';

const ITEM = 'i:';
const GROUP = 'g:';

export type TreeGroupKind = 'custom' | 'rest' | 'auto';

interface DragData {
  type: 'item' | 'group';
  groupId: string;
  kind: TreeGroupKind;
  itemId?: string;
  collapsed?: boolean;
  empty?: boolean;
}

function focusRow(el: Element | null | undefined) {
  if (el instanceof HTMLElement) el.focus();
}

export interface TreeContainer {
  id: string;
  kind: TreeGroupKind;
  collapsed: boolean;
  ids: string[];
}

export interface SidebarTreeProps {
  label: string;
  groups: SidebarGroup[];
  onGroupsChange: (next: SidebarGroup[]) => void;
  containers: TreeContainer[];
  renderOverlay: (drag: { type: 'item'; id: string } | { type: 'group'; id: string }) => ReactNode;
  children: (order: (groupId: string) => string[], dragging: string | null) => ReactNode;
}

type Lists = Record<string, string[]>;

export function SidebarTree({ label, groups, onGroupsChange, containers, renderOverlay, children }: SidebarTreeProps) {
  const root = useRef<HTMLDivElement>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [active, setActive] = useState<{ type: 'item' | 'group'; id: string } | null>(null);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }));

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    if (rows.length === 0) return;
    const current = rows.find((r) => r.tabIndex === 0);
    const target = current ?? rows.find((r) => r.dataset['treeActive']) ?? rows[0]!;
    for (const r of rows) r.tabIndex = r === target ? 0 : -1;
  });

  const onFocus = (e: React.FocusEvent) => {
    const row = (e.target as HTMLElement).closest('[role="treeitem"]');
    if (!row || !root.current) return;
    for (const r of Array.from(root.current.querySelectorAll<HTMLElement>('[role="treeitem"]'))) r.tabIndex = r === row ? 0 : -1;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (rowMenuOpen() || target.matches('input, textarea') || e.altKey || e.metaKey || e.ctrlKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const rows = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const current = target.closest('[role="treeitem"]');
    const i = rows.findIndex((r) => r === current);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
    e.preventDefault();
    focusRow(rows[next]);
  };

  const byId = new Map(containers.map((c) => [c.id, c]));
  const base = (): Lists => Object.fromEntries(containers.map((c) => [c.id, c.ids]));
  const order = (groupId: string) => lists?.[groupId] ?? byId.get(groupId)?.ids ?? [];
  const containerOf = (itemId: string, from: Lists) => Object.keys(from).find((k) => from[k]!.includes(itemId)) ?? null;

  const collision: CollisionDetection = (args) => {
    const data = args.active.data.current as DragData | undefined;
    const droppableContainers = args.droppableContainers.filter((c) => {
      const d = c.data.current as DragData | undefined;
      if (!d) return false;
      if (data?.type === 'group') return d.type === 'group' && d.kind === 'custom';
      if (d.type === 'group' && !d.empty) return false;
      return d.kind !== 'auto';
    });
    return closestCenter({ ...args, droppableContainers });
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
      if (!from || from === to || (o.type === 'group' && o.collapsed) || !(to in cur)) return cur;
      const target = cur[to]!.filter((id) => id !== d.itemId);
      const overIndex = o.type === 'item' ? target.indexOf(o.itemId!) : 0;
      const rect = a.rect.current.translated;
      const below = o.type === 'item' && rect && over ? rect.top > over.rect.top + over.rect.height / 2 : false;
      target.splice(overIndex < 0 ? target.length : overIndex + (below ? 1 : 0), 0, d.itemId!);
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
      if (index >= 0) onGroupsChange(moveGroup(groups, d.groupId, index));
      return;
    }
    const itemId = d.itemId!;
    if (o.kind === 'auto') return;
    let to = o.groupId;
    let place: ItemPlace = o.type === 'group' ? (o.collapsed ? 'end' : 'start') : 'end';
    if (!(o.type === 'group' && o.collapsed)) {
      const within = containerOf(itemId, cur) ?? to;
      to = within;
      let list = cur[to] ?? [];
      if (o.type === 'item' && o.itemId !== itemId && list.includes(o.itemId!)) {
        list = arrayMove(list, list.indexOf(itemId), list.indexOf(o.itemId!));
      }
      const pos = list.indexOf(itemId);
      const next = list[pos + 1];
      const prev = list[pos - 1];
      place = next ? { before: next } : prev ? { after: prev } : place;
    }
    const kind = byId.get(to)?.kind;
    if (kind === 'auto') return;
    const target = kind === 'rest' ? null : to;
    if (target === null && !groups.some((g) => g.items.includes(itemId))) return;
    onGroupsChange(moveItem(groups, itemId, target, place));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={reset}
      accessibility={{ screenReaderInstructions: { draggable: shellMessages.t('tree.dragHelp') } }}
    >
      <div ref={root} role="tree" aria-label={label} className="space-y-3" onKeyDown={onKeyDown} onFocus={onFocus} data-dragging={active ? active.type : undefined}>
        <SortableContext items={groups.map((g) => GROUP + g.id)} strategy={verticalListSortingStrategy}>
          {children(order, active?.type === 'item' ? active.id : null)}
        </SortableContext>
      </div>
      <DragOverlay dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }}>
        {active ? <div className="rounded-md bg-sidebar-active text-sidebar-fg shadow-pop ring-1 ring-sidebar-ink/10">{renderOverlay(active)}</div> : null}
      </DragOverlay>
    </DndContext>
  );
}

export interface SidebarTreeGroupProps {
  id: string;
  kind: TreeGroupKind;
  name: string;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  badge?: number;
  badgeLabel?: string;
  menu?: MenuItem[];
  action?: ReactNode;
  renaming?: boolean;
  onRename?: (name: string | null) => void;
  onStartRename?: () => void;
  onMove?: (delta: -1 | 1) => void;
  ids: string[];
  dragging?: boolean;
  emptyHint?: string;
  children: ReactNode;
}

export function SidebarTreeGroup(props: SidebarTreeGroupProps) {
  const { id, kind, name, collapsed, onCollapsedChange, badge = 0, badgeLabel, menu, action, renaming, onRename, onStartRename, onMove, ids, dragging, emptyHint, children } = props;
  const rowMenu = useRowMenu(menu);
  const empty = ids.length === 0;
  const data: DragData = { type: 'group', groupId: id, kind, collapsed, empty: collapsed || empty };
  const sortable = useSortable({ id: GROUP + id, data, disabled: { draggable: kind !== 'custom' || !!renaming, droppable: false } });
  const { setNodeRef, listeners, transform, transition, isDragging, isOver, active } = sortable;
  const rowDrag = (active?.data.current as DragData | undefined)?.type === 'item';

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) =>
    handleTreeRowKey(e, {
      onActivate: () => onCollapsedChange(!collapsed),
      onExpand: (row) => (collapsed ? onCollapsedChange(false) : focusRow(row.querySelector('[role="group"] [role="treeitem"]'))),
      onCollapse: () => !collapsed && onCollapsedChange(true),
      onMenu: rowMenu.open,
      ...(onStartRename ? { onRename: onStartRename } : {}),
      ...(onMove ? { onMove } : {}),
    });

  return (
    <div
      ref={setNodeRef}
      role="treeitem"
      aria-level={1}
      aria-expanded={!collapsed}
      aria-label={badge > 0 && collapsed && badgeLabel ? `${name}, ${badgeLabel}` : name}
      tabIndex={-1}
      data-group={id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onKeyDown={onKeyDown}
      className={cn('rounded-md outline-none [&:focus-visible>[data-tree-row]]:ring-2 [&:focus-visible>[data-tree-row]]:ring-ring', isDragging && 'opacity-40')}
    >
      <div
        data-tree-row
        {...(kind === 'custom' && !renaming ? listeners : {})}
        onClick={() => !renaming && onCollapsedChange(!collapsed)}
        onContextMenu={rowMenu.onContextMenu}
        className={cn(
          'group/head flex h-6 cursor-pointer items-center gap-1 rounded-md pr-1 pl-0.5 text-xs font-medium text-sidebar-muted transition-colors select-none hover:text-sidebar-fg',
          rowDrag && isOver && kind !== 'auto' && 'bg-hover text-sidebar-fg ring-1 ring-accent/60',
        )}
      >
        <span aria-hidden className="grid size-4 shrink-0 place-items-center">
          {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </span>
        {renaming && onRename ? (
          <RenameInput
            initial={name}
            label={shellMessages.t('tree.name')}
            onDone={onRename}
            className="h-6 min-w-0 flex-1 rounded border border-sidebar-ink/15 bg-surface px-1.5 text-xs font-semibold tracking-normal text-sidebar-ink normal-case outline-none focus:border-accent"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate">{name}</span>
        )}
        {collapsed && badge > 0 && (
          <span aria-hidden>
            <CountBadge count={badge} tone="quiet" />
          </span>
        )}
        {menu && rowMenu.has && !renaming && (
          <RowMenu
            items={menu}
            buttonRef={rowMenu.ref}
            label={shellMessages.t('tree.optionsOf', { name })}
            title={shellMessages.t('tree.options')}
            className="grid size-5 place-items-center rounded text-sidebar-muted opacity-0 transition-opacity group-hover/head:opacity-100 hover:bg-hover hover:text-sidebar-ink aria-expanded:opacity-100 pointer-coarse:opacity-100"
          />
        )}
        {action && (
          <span className="normal-case" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
            {action}
          </span>
        )}
      </div>
      <Collapse open={!collapsed}>
        <div role="group" className="space-y-px pt-1">
          <SortableContext items={ids.map((i) => ITEM + i)} strategy={verticalListSortingStrategy}>
            {children}
          </SortableContext>
          {empty && kind === 'custom' && (
            <p className={cn('rounded-md border border-dashed px-2 py-1 text-xs transition-colors', dragging ? 'border-accent/60 text-sidebar-fg' : 'border-sidebar-ink/10 text-sidebar-muted')}>
              {emptyHint}
            </p>
          )}
        </div>
      </Collapse>
    </div>
  );
}

export interface SidebarTreeItemProps {
  id: string;
  groupId: string;
  kind: TreeGroupKind;
  active?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  name: string;
  trailing?: ReactNode;
  muted?: boolean;
  onOpen: () => void;
  menu?: MenuItem[];
  onMove?: (delta: -1 | 1) => void;
}

export function SidebarTreeItem({ id, groupId, kind, active, icon, label, name, trailing, muted, onOpen, menu, onMove }: SidebarTreeItemProps) {
  const data: DragData = { type: 'item', groupId, kind, itemId: id };
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: ITEM + id, data });

  return (
    <TreeRow
      ref={setNodeRef}
      level={2}
      aria-selected={!!active}
      aria-current={active ? 'page' : undefined}
      aria-label={name}
      data-tree-active={active || undefined}
      data-item={id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
      onClick={onOpen}
      keys={{ onActivate: onOpen, onCollapse: (row) => focusRow(row.parentElement?.closest('[role="treeitem"]')), ...(onMove ? { onMove } : {}) }}
      icon={icon}
      label={label}
      trailing={trailing}
      active={!!active}
      muted={!!muted}
      className={cn(isDragging && 'opacity-30')}
      {...(menu ? { menu, menuLabel: shellMessages.t('tree.optionsOf', { name }), menuTitle: shellMessages.t('tree.options') } : {})}
    />
  );
}

export function SidebarTreeOverlay({ icon, label, heading }: { icon?: ReactNode; label: ReactNode; heading?: boolean }) {
  return (
    <div className={cn('flex w-60 cursor-grabbing items-center gap-2 px-2', heading ? 'h-7 text-xs font-medium text-sidebar-fg' : 'py-1 text-sm text-sidebar-ink')}>
      {heading ? (
        <ChevronDown aria-hidden className="size-3.5 text-sidebar-muted" />
      ) : (
        icon && <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted [&>svg]:size-4">{icon}</span>
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </div>
  );
}

export function SidebarTreeMore({ hidden, expanded, onToggle }: { hidden: number; expanded: boolean; onToggle: () => void }) {
  if (!expanded && hidden <= 0) return null;
  return (
    <TreeRow
      level={2}
      aria-selected={false}
      onClick={onToggle}
      keys={{ onActivate: onToggle }}
      icon={<ChevronDown className={cn('size-4 transition-transform', expanded && 'rotate-180')} />}
      iconInherit
      label={expanded ? shellMessages.t('sidebar.showLess') : shellMessages.t('sidebar.showMore', { count: hidden })}
      muted
      className="hover:text-sidebar-fg"
    />
  );
}

export interface GroupCopy {
  moveTo: string;
  none: string;
  create: string;
  remove: string;
  removed: (name: string) => string;
  reset: string;
  publish: string;
  unpublish: string;
  published: string;
  emptyHint: string;
}

export function itemMoveMenu(opts: {
  groups: SidebarGroup[];
  itemId: string;
  copy: GroupCopy;
  onChange: (next: SidebarGroup[]) => void;
  onCreate: (itemId: string) => void;
  extra?: MenuItem[];
}): MenuItem[] {
  const { groups, itemId, copy, onChange, onCreate, extra = [] } = opts;
  const current = groups.find((g) => g.items.includes(itemId)) ?? null;
  const index = current ? current.items.indexOf(itemId) : -1;
  const items: MenuItem[] = [...extra, ...(extra.length ? [{ type: 'separator' as const }] : []), { type: 'label', label: copy.moveTo }];
  for (const g of groups) {
    if (g.id === current?.id) continue;
    items.push({ label: g.name, icon: <Folder />, onSelect: () => onChange(moveItem(groups, itemId, g.id)) });
  }
  if (current) items.push({ label: copy.none, icon: <FolderInput />, onSelect: () => onChange(moveItem(groups, itemId, null)) });
  items.push({ label: `${copy.create}…`, icon: <FolderPlus />, onSelect: () => onCreate(itemId) });
  if (current && current.items.length > 1) {
    items.push({ type: 'separator' });
    items.push({
      label: shellMessages.t('tree.moveUp'),
      icon: <MoveUp />,
      hint: 'Alt+↑',
      disabled: index <= 0,
      onSelect: () => onChange(moveItem(groups, itemId, current.id, index <= 1 ? 'start' : { before: current.items[index - 1]! })),
    });
    items.push({
      label: shellMessages.t('tree.moveDown'),
      icon: <MoveDown />,
      hint: 'Alt+↓',
      disabled: index >= current.items.length - 1,
      onSelect: () => onChange(moveItem(groups, itemId, current.id, { after: current.items[index + 1] ?? itemId })),
    });
  }
  return items;
}

export function useGroupActions(sg: SidebarGroupsApi, copy: GroupCopy) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const { groups } = sg;

  const create = useCallback(
    (itemId?: string) => {
      const id = newGroupId();
      sg.setGroups((cur) => {
        const next = createGroup(cur, id, copy.create);
        return itemId ? moveItem(next, itemId, id) : next;
      });
      setRenaming(id);
    },
    [sg, copy.create],
  );

  const rename = (id: string) => (name: string | null) => {
    setRenaming(null);
    if (name) sg.setGroups((cur) => renameGroup(cur, id, name));
  };

  const move = (id: string) => (delta: -1 | 1) => {
    const i = groups.findIndex((g) => g.id === id);
    if (i < 0 || i + delta < 0 || i + delta >= groups.length) return;
    sg.setGroups((cur) => moveGroup(cur, id, i + delta));
  };

  const remove = (group: SidebarGroup) => {
    const before = groups;
    sg.setGroups((cur) => deleteGroup(cur, group.id));
    toast.success(copy.removed(group.name), { action: { label: shellMessages.t('tree.undo'), onClick: () => sg.setGroups(before) } });
  };

  const groupMenu = (group: SidebarGroup): MenuItem[] => {
    const i = groups.findIndex((g) => g.id === group.id);
    return [
      { label: shellMessages.t('tree.rename'), icon: <Pencil />, hint: 'F2', onSelect: () => setRenaming(group.id) },
      { label: shellMessages.t('tree.moveUp'), icon: <MoveUp />, hint: 'Alt+↑', disabled: i <= 0, onSelect: () => move(group.id)(-1) },
      { label: shellMessages.t('tree.moveDown'), icon: <MoveDown />, hint: 'Alt+↓', disabled: i >= groups.length - 1, onSelect: () => move(group.id)(1) },
      { type: 'separator' },
      { label: copy.remove, icon: <Trash2 />, danger: true, onSelect: () => remove(group) },
    ];
  };

  const itemMenu = (itemId: string, extra?: MenuItem[]) => itemMoveMenu({ groups, itemId, copy, onChange: (next) => sg.setGroups(next), onCreate: create, ...(extra ? { extra } : {}) });

  const layoutMenu = (): MenuItem[] => {
    const { layout } = sg;
    const items: MenuItem[] = [{ label: copy.create, icon: <FolderPlus />, onSelect: () => create() }];
    if (layout.source === 'personal' && layout.orgDefault) items.push({ label: copy.reset, icon: <RotateCcw />, onSelect: () => sg.resetToDefault() });
    if (sg.canPublish && (groups.length > 0 || layout.orgDefault)) {
      items.push({ type: 'separator' }, { type: 'label', label: shellMessages.t('tree.forOrg') });
      if (groups.length > 0) {
        items.push({
          label: copy.publish,
          icon: <Building2 />,
          onSelect: () =>
            void sg.publishDefault(groups).then(
              () => toast.success(copy.published, { description: shellMessages.t('tree.publishedBody') }),
              () => toast.error(shellMessages.t('tree.publishFailed')),
            ),
        });
      }
      if (layout.orgDefault) {
        items.push({
          label: copy.unpublish,
          icon: <FolderMinus />,
          danger: true,
          onSelect: () => void sg.publishDefault(null).catch(() => toast.error(shellMessages.t('tree.unpublishFailed'))),
        });
      }
    }
    return items;
  };

  return { renaming, setRenaming, create, rename, move, groupMenu, itemMenu, layoutMenu };
}
