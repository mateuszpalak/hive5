import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  closestCorners,
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronRight, Plus } from 'lucide-react';
import type { Id, Task } from '@hive/contracts';
import { Button, cn, ILLUSTRATIONS } from '@/ui';
import { groupByColumn, serverIndex } from './logic';
import { TaskCard } from './TaskCard';
import type { TaskColumn } from './types';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export interface BoardProps {
  columns: TaskColumn[];
  /** visible (filtered) tasks */
  tasks: Task[];
  /** every task of the board (for server indexes when filters hide some) */
  allTasks: Task[];
  keyPrefix: string;
  onOpen: (task: Task) => void;
  onMove: (input: { taskId: Id; status: string; index: number }) => void;
  onAdd: (status: string) => void;
  /** "All boards": the columns of the task's own board (card menu) and its board's name */
  columnsFor?: ((task: Task) => TaskColumn[]) | undefined;
  boardNameFor?: ((task: Task) => string | undefined) | undefined;
}

const COL_PREFIX = 'col:';
type Items = Record<string, Id[]>;

function toItems(grouped: Record<string, Task[]>): Items {
  return Object.fromEntries(Object.entries(grouped).map(([k, ts]) => [k, ts.map((t) => t.id)]));
}

export function Board({ columns, tasks, allTasks, keyPrefix, onOpen, onMove, onAdd, columnsFor, boardNameFor }: BoardProps) {
  const grouped = useMemo(() => groupByColumn(tasks, columns), [tasks, columns]);
  const allGrouped = useMemo(() => groupByColumn(allTasks, columns), [allTasks, columns]);
  const baseItems = useMemo(() => toItems(grouped), [grouped]);
  const byId = useMemo(() => new Map(allTasks.map((t) => [t.id, t])), [allTasks]);
  const [dragItems, setDragItems] = useState<Items | null>(null);
  const [activeId, setActiveId] = useState<Id | null>(null);
  const items = dragItems ?? baseItems;
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const start = el.scrollLeft > 4;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, columns.length]);

  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }));

  const containerOf = (id: UniqueIdentifier, from: Items = items): string | null => {
    const s = String(id);
    if (s.startsWith(COL_PREFIX)) return s.slice(COL_PREFIX.length);
    return Object.keys(from).find((k) => from[k]!.includes(s)) ?? null;
  };

  const reset = () => {
    setDragItems(null);
    setActiveId(null);
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDragItems(baseItems);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setDragItems((prev) => {
      const cur = prev ?? baseItems;
      const from = containerOf(active.id, cur);
      const to = containerOf(over.id, cur);
      if (!from || !to || from === to) return cur;
      const fromList = cur[from]!.filter((id) => id !== active.id);
      const toList = cur[to]!.slice();
      const overIndex = toList.indexOf(String(over.id));
      const activeRect = active.rect.current.translated;
      const below = activeRect && overIndex >= 0 ? activeRect.top > over.rect.top + over.rect.height / 2 : false;
      const insertAt = overIndex >= 0 ? overIndex + (below ? 1 : 0) : toList.length;
      toList.splice(insertAt, 0, String(active.id));
      return { ...cur, [from]: fromList, [to]: toList };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const cur = dragItems ?? baseItems;
    const id = String(active.id);
    const task = byId.get(id);
    const to = over ? containerOf(over.id, cur) : null;
    if (!task || !to) return reset();
    let list = cur[to]!;
    const overId = over ? String(over.id) : null;
    if (overId && !overId.startsWith(COL_PREFIX) && overId !== id) {
      const oldIndex = list.indexOf(id);
      const newIndex = list.indexOf(overId);
      if (oldIndex >= 0 && newIndex >= 0) list = arrayMove(list, oldIndex, newIndex);
    }
    const pos = list.indexOf(id);
    const prevId = pos > 0 ? list[pos - 1]! : null;
    const nextId = pos >= 0 && pos < list.length - 1 ? list[pos + 1]! : null;
    const fullIds = (allGrouped[to] ?? []).map((t) => t.id);
    const index = serverIndex(fullIds, id, prevId, nextId);
    const currentIndex = fullIds.indexOf(id);
    reset();
    if (task.status === to && currentIndex === index) return;
    onMove({ taskId: id, status: to, index });
  };

  const active = activeId ? byId.get(activeId) : undefined;
  // one bee on the board is charming, five is wallpaper: only the first empty open column gets it
  const mascotColumn = columns.find((c) => !c.isDone && (items[c.key]?.length ?? 0) === 0)?.key ?? null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={reset}
    >
      <div className="relative h-full">
        <div
          ref={scroller}
          onScroll={measure}
          className="flex h-full snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pt-1 pb-4 scrollbar-thin sm:snap-none sm:gap-4 sm:px-6"
        >
          {columns.map((col) => (
            <BoardColumn
              key={col.key}
              column={col}
              ids={items[col.key] ?? []}
              visible={grouped[col.key]?.length ?? 0}
              total={allGrouped[col.key]?.length ?? 0}
              byId={byId}
              columns={columns}
              columnsFor={columnsFor}
              boardNameFor={boardNameFor}
              keyPrefix={keyPrefix}
              activeId={activeId}
              quiet={allTasks.length === 0}
              mascot={col.key === mascotColumn}
              onOpen={onOpen}
              onAdd={() => onAdd(col.key)}
              onMove={(taskId, status) => onMove({ taskId, status, index: allGrouped[status]?.length ?? 0 })}
            />
          ))}
        </div>
        {/* more columns off-screen: fade the edge and offer a nudge */}
        {edges.start && <div className="pointer-events-none absolute inset-y-0 left-0 w-10 bg-linear-to-r from-bg to-transparent" aria-hidden />}
        {edges.end && (
          <>
            <div className="pointer-events-none absolute inset-y-0 right-0 w-16 bg-linear-to-l from-bg to-transparent" aria-hidden />
            <Button
              variant="secondary"
              size="icon-sm"
              className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-full shadow-pop sm:inline-flex"
              aria-label={tr('showMoreColumns')}
              onClick={() => scroller.current?.scrollBy({ left: 300, behavior: 'smooth' })}
            >
              <ChevronRight className="size-4" />
            </Button>
          </>
        )}
      </div>
      <DragOverlay dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }}>
        {active ? <TaskCard task={active} taskKey={`${keyPrefix}-${active.number}`} columns={columnsFor?.(active) ?? columns} boardName={boardNameFor?.(active)} onOpen={() => {}} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function BoardColumn(props: {
  column: TaskColumn;
  ids: Id[];
  /** tasks shown after filters (stable while dragging) */
  visible: number;
  total: number;
  byId: Map<Id, Task>;
  columns: TaskColumn[];
  columnsFor?: ((task: Task) => TaskColumn[]) | undefined;
  boardNameFor?: ((task: Task) => string | undefined) | undefined;
  keyPrefix: string;
  activeId: Id | null;
  /** the whole board is empty (a banner above already says so): empty lanes stay passive, no bee */
  quiet?: boolean;
  /** this empty column carries the board's one bee */
  mascot?: boolean;
  onOpen: (task: Task) => void;
  onAdd: () => void;
  onMove: (taskId: Id, status: string) => void;
}) {
  const { column, ids, byId } = props;
  const { setNodeRef, isOver } = useDroppable({ id: `${COL_PREFIX}${column.key}`, data: { type: 'column' } });
  const shown = props.visible;
  return (
    <section
      aria-label={column.name}
      className={cn(
        // D69: a flat lane on the content plane, no box of its own; a drag over it lays the faint fill under the lane.
        // Phones: one swipeable column at a time (snap); wider screens: columns share the width (min 13rem) and scroll only when they can't fit
        '-mx-1 flex max-h-full w-[85vw] max-w-80 shrink-0 snap-start flex-col rounded-xl transition-colors duration-(--motion-normal) motion-reduce:transition-none sm:w-auto sm:min-w-52 sm:flex-1 sm:shrink',
        isOver && 'bg-fill',
      )}
    >
      <header className="flex h-control-lg shrink-0 items-center gap-2 px-1">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: column.color ?? 'var(--color-subtle)' }} aria-hidden />
        <h2 className="min-w-0 truncate text-sm font-semibold">{column.name}</h2>
        <span
          className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-sm bg-fill px-1 text-xs font-medium text-muted tabular-nums"
          title={shown !== props.total ? tr('ofFiltered', { shown, total: props.total }) : undefined}
        >
          {shown !== props.total ? `${shown}/${props.total}` : props.total}
        </span>
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" className="text-muted hover:text-fg" aria-label={tr('addATaskTo', { name: column.name })} onClick={props.onAdd}>
          <Plus className="size-4" />
        </Button>
      </header>
      {/* 4 px inside the lane keeps the cards' focus ring clear of the scroll clip */}
      <div ref={setNodeRef} className="flex min-h-24 flex-1 flex-col gap-1.5 overflow-y-auto p-1 scrollbar-thin">
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {ids.map((id) => {
            const task = byId.get(id);
            return task ? (
              <SortableCard
                key={id}
                task={task}
                taskKey={`${props.keyPrefix}-${task.number}`}
                columns={props.columnsFor?.(task) ?? props.columns}
                boardName={props.boardNameFor?.(task)}
                onOpen={() => props.onOpen(task)}
                onMove={(status) => props.onMove(id, status)}
              />
            ) : null;
          })}
        </SortableContext>
        {/* an empty lane: a quiet hint in the faint well (like ListEmpty), sized to its text, never a big dashed box */}
        {ids.length === 0 && props.quiet && column.isDone && (
          // whole board empty: the header button and the column "+" already offer "add"; keep the lanes passive
          <div className="rounded-xl bg-fill px-3 py-4 text-center text-xs text-muted">{tr('finishedTasksLandHere')}</div>
        )}
        {ids.length === 0 && !props.quiet && (
          <button
            type="button"
            onClick={props.onAdd}
            className="group/empty flex flex-col items-center justify-center gap-1.5 rounded-xl bg-fill px-3 py-4 text-xs text-muted transition-colors duration-(--motion-normal) hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
          >
            {!props.activeId && props.mascot && (
              <img
                src={ILLUSTRATIONS.bee}
                alt=""
                draggable={false}
                className="h-8 w-auto opacity-75 saturate-[0.6] transition duration-300 select-none group-hover/empty:-translate-y-0.5 group-hover/empty:opacity-100 group-hover/empty:saturate-100 motion-reduce:transition-none motion-reduce:group-hover/empty:translate-y-0 dark:opacity-60"
              />
            )}
            {props.activeId ? (
              tr('dropHere')
            ) : column.isDone ? (
              tr('finishedTasksLandHere')
            ) : props.mascot ? (
              tr('emptyAddATask')
            ) : (
              <span className="inline-flex items-center gap-1">
                <Plus className="size-3.5" /> {tr('addTask')}
              </span>
            )}
          </button>
        )}
      </div>
    </section>
  );
}

function SortableCard({
  task,
  taskKey,
  columns,
  boardName,
  onOpen,
  onMove,
}: {
  task: Task;
  taskKey: string;
  columns: TaskColumn[];
  boardName?: string | undefined;
  onOpen: () => void;
  onMove: (status: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, data: { type: 'task' } });
  return (
    <TaskCard
      ref={setNodeRef}
      task={task}
      taskKey={taskKey}
      columns={columns}
      boardName={boardName}
      onOpen={onOpen}
      onMove={onMove}
      dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      // keep our own button semantics/label (attributes set role="button" + aria-describedby)
      role="button"
    />
  );
}
