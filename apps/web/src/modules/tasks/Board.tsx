import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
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
import { DEFAULT_TASK_COLUMN_COLORS, type Id, type Task } from '@hive/contracts';
import { Button, cn, RollingNumber } from '@/ui';
import { groupByColumn, serverIndex } from './logic';
import { TaskCard } from './TaskCard';
import { CARD_ATTRIBUTE, useCardMotion, useReceivedPulse } from './card-motion';
import { LANE_PREFIX, laneUnderPointer } from './lane-collision';
import { LiftedCard } from './LiftedCard';
import type { TaskColumn } from './types';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export interface BoardProps {
  columns: TaskColumn[];
  tasks: Task[];
  allTasks: Task[];
  keyPrefix: string;
  onOpen: (task: Task) => void;
  onMove: (input: { taskId: Id; status: string; index: number }) => void;
  onAdd: (status: string) => void;
  columnsFor?: ((task: Task) => TaskColumn[]) | undefined;
  boardNameFor?: ((task: Task) => string | undefined) | undefined;
  selectedId?: Id | null | undefined;
}

const COLUMN_TOKEN: Readonly<Record<string, string>> = {
  backlog: 'var(--color-idle)',
  todo: 'var(--color-muted)',
  in_progress: 'var(--color-working)',
  in_review: 'var(--color-review)',
  done: 'var(--color-done)',
};

const DEFAULT_COLOR: Readonly<Record<string, string>> = DEFAULT_TASK_COLUMN_COLORS;

export function columnColor(column: Pick<TaskColumn, 'key' | 'color' | 'isDone'>): string {
  const token = COLUMN_TOKEN[column.key];
  if (token && (column.color === null || column.color.toLowerCase() === DEFAULT_COLOR[column.key])) return token;
  if (column.color) return column.color;
  return column.isDone ? 'var(--color-done)' : 'var(--color-subtle)';
}

const PHONE_QUERY = '(max-width: 639px)';
const LANE_INSET = 16;
const DROP_WAIT_MS = 700;
type Items = Record<string, Id[]>;

function toItems(grouped: Record<string, Task[]>): Items {
  return Object.fromEntries(Object.entries(grouped).map(([k, ts]) => [k, ts.map((t) => t.id)]));
}

export function Board({ columns, tasks, allTasks, keyPrefix, onOpen, onMove, onAdd, columnsFor, boardNameFor, selectedId }: BoardProps) {
  const grouped = useMemo(() => groupByColumn(tasks, columns), [tasks, columns]);
  const allGrouped = useMemo(() => groupByColumn(allTasks, columns), [allTasks, columns]);
  const baseItems = useMemo(() => toItems(grouped), [grouped]);
  const byId = useMemo(() => new Map(allTasks.map((t) => [t.id, t])), [allTasks]);
  const [dragItems, setDragItems] = useState<Items | null>(null);
  const [activeId, setActiveId] = useState<Id | null>(null);
  const [dropped, setDropped] = useState<Items | null>(null);
  useEffect(() => setDropped(null), [baseItems]);
  useEffect(() => {
    if (!dropped) return;
    const giveUp = setTimeout(() => setDropped(null), DROP_WAIT_MS);
    return () => clearTimeout(giveUp);
  }, [dropped]);
  const items = dragItems ?? dropped ?? baseItems;
  const collision = laneUnderPointer((lane) => items[lane] ?? []);
  const scroller = useRef<HTMLDivElement>(null);
  const compact = selectedId != null;
  useCardMotion(scroller, items, activeId !== null, compact);
  const startedAtTasks = useRef(false);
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
    if (s.startsWith(LANE_PREFIX)) return s.slice(LANE_PREFIX.length);
    return Object.keys(from).find((k) => from[k]!.includes(s)) ?? null;
  };

  const reset = () => {
    setDragItems(null);
    setActiveId(null);
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDropped(null);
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
    if (overId && !overId.startsWith(LANE_PREFIX) && overId !== id) {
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
    setDropped({ ...cur, [to]: list });
    onMove({ taskId: id, status: to, index });
  };

  useEffect(() => {
    const el = scroller.current;
    if (startedAtTasks.current || !el || tasks.length === 0) return;
    startedAtTasks.current = true;
    if (typeof window.matchMedia !== 'function' || !window.matchMedia(PHONE_QUERY).matches) return;
    const first = columns.findIndex((c) => (grouped[c.key]?.length ?? 0) > 0);
    const lane = first > 0 ? el.children[first] : null;
    if (lane instanceof HTMLElement) el.scrollLeft = lane.offsetLeft - el.offsetLeft - LANE_INSET;
  }, [tasks.length, columns, grouped]);

  const active = activeId ? byId.get(activeId) : undefined;
  const mascotColumn = columns.find((c) => !c.isDone && (items[c.key]?.length ?? 0) === 0)?.key ?? null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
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
          className={cn('flex h-full snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto overscroll-x-contain px-4 pt-1 pb-4 scrollbar-thin sm:snap-none', !compact && 'sm:px-6')}
        >
          {columns.map((col) =>
            compact && allTasks.length > 0 && (baseItems[col.key]?.length ?? 0) === 0 ? (
              <CollapsedLane key={col.key} column={col} total={allGrouped[col.key]?.length ?? 0} onAdd={() => onAdd(col.key)} />
            ) : (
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
                selectedId={selectedId}
                quiet={allTasks.length === 0}
                mascot={col.key === mascotColumn}
                onOpen={onOpen}
                onAdd={() => onAdd(col.key)}
                onMove={(taskId, status) => onMove({ taskId, status, index: allGrouped[status]?.length ?? 0 })}
                compact={compact}
              />
            ),
          )}
        </div>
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
      <DragOverlay dropAnimation={{ duration: 220, easing: 'cubic-bezier(0.165, 0.84, 0.44, 1)' }}>
        {active ? (
          <LiftedCard>
            <TaskCard task={active} taskKey={`${keyPrefix}-${active.number}`} columns={columnsFor?.(active) ?? columns} boardName={boardNameFor?.(active)} onOpen={() => {}} overlay />
          </LiftedCard>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function BoardColumn(props: {
  column: TaskColumn;
  ids: Id[];
  visible: number;
  total: number;
  byId: Map<Id, Task>;
  columns: TaskColumn[];
  columnsFor?: ((task: Task) => TaskColumn[]) | undefined;
  boardNameFor?: ((task: Task) => string | undefined) | undefined;
  keyPrefix: string;
  activeId: Id | null;
  selectedId?: Id | null | undefined;
  quiet?: boolean;
  mascot?: boolean;
  compact: boolean;
  onOpen: (task: Task) => void;
  onAdd: () => void;
  onMove: (taskId: Id, status: string) => void;
}) {
  const { column, ids, byId } = props;
  const { setNodeRef, isOver } = useDroppable({ id: `${LANE_PREFIX}${column.key}`, data: { type: 'column' } });
  const shown = props.visible;
  const mark = useRef<HTMLSpanElement>(null);
  useReceivedPulse(mark, props.total);
  return (
    <section
      aria-label={column.name}
      className={cn(
        'flex max-h-full w-[85vw] max-w-80 shrink-0 snap-start flex-col rounded-md transition-colors duration-(--motion-normal) motion-reduce:transition-none sm:w-auto sm:max-w-none sm:flex-1 sm:shrink sm:basis-0',
        props.compact ? 'sm:min-w-32' : 'sm:min-w-52',
        isOver && 'bg-selected',
      )}
    >
      <header className="flex h-7 shrink-0 items-center gap-2 px-1 pointer-coarse:h-touch">
        <span ref={mark} className="size-2 shrink-0 rounded-full border-[1.5px]" style={{ borderColor: columnColor(column) }} aria-hidden />
        <h2 className="min-w-0 truncate text-sm font-medium">{column.name}</h2>
        <span className="shrink-0 text-small text-subtle tabular-nums" title={shown !== props.total ? tr('ofFiltered', { shown, total: props.total }) : undefined}>
          <RollingNumber value={shown} label={shown !== props.total ? `${shown}/${props.total}` : String(props.total)} />
        </span>
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" className="text-subtle hover:text-ink" aria-label={tr('addATaskTo', { name: column.name })} onClick={props.onAdd}>
          <Plus className="size-4" />
        </Button>
      </header>
      <div ref={setNodeRef} className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto pt-2 pb-1 scrollbar-thin">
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
                selected={props.selectedId === id}
              />
            ) : null;
          })}
        </SortableContext>
        {ids.length === 0 && props.quiet && column.isDone && <div className="rounded-md border border-dashed border-line px-3 py-4 text-center text-xs text-subtle">{tr('finishedTasksLandHere')}</div>}
        {ids.length === 0 && !props.quiet && (
          <button
            type="button"
            onClick={props.onAdd}
            className="group/empty flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-line px-3 py-4 text-xs text-subtle transition-colors duration-(--motion-normal) hover:border-line-strong hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
          >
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

function CollapsedLane({ column, total, onAdd }: { column: TaskColumn; total: number; onAdd: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${LANE_PREFIX}${column.key}`, data: { type: 'column' } });
  return (
    <section
      ref={setNodeRef}
      aria-label={column.name}
      className={cn(
        'flex max-h-full w-10 shrink-0 snap-start flex-col items-center gap-2 rounded-md py-1 transition-colors duration-(--motion-normal) motion-reduce:transition-none',
        isOver && 'bg-selected',
      )}
    >
      <Button variant="ghost" size="icon-sm" className="text-subtle hover:text-ink" aria-label={tr('addATaskTo', { name: column.name })} onClick={onAdd}>
        <Plus className="size-4" />
      </Button>
      <span className="size-2 shrink-0 rounded-full border-[1.5px]" style={{ borderColor: columnColor(column) }} aria-hidden />
      <h2 className="min-h-0 truncate text-sm font-medium text-muted [writing-mode:vertical-rl]">{column.name}</h2>
      <span className="shrink-0 text-small text-subtle tabular-nums" title={total > 0 ? tr('ofFiltered', { shown: 0, total }) : undefined}>
        {total > 0 ? `0/${total}` : 0}
      </span>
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
  selected,
}: {
  task: Task;
  taskKey: string;
  columns: TaskColumn[];
  boardName?: string | undefined;
  onOpen: () => void;
  onMove: (status: string) => void;
  selected: boolean;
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
      selected={selected}
      dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...{ [CARD_ATTRIBUTE]: task.id }}
      {...attributes}
      {...listeners}
      role="button"
    />
  );
}
