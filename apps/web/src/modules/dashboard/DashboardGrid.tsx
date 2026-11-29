import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from 'react';
import {
  closestCenter,
  DndContext,
  DragOverlay,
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
import { SortableContext, useSortable } from '@dnd-kit/sortable';
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical } from 'lucide-react';
import { Button, cn } from '@/ui';
import { moveVisibleWidget, positionLabel, reorderWidget, widgetSpans, type ResolvedWidget, type WidgetId, type WidgetSpan } from './logic';

type Render = (id: WidgetId) => ReactNode;

const spanClass = (span: WidgetSpan) => (span === 'full' ? 'lg:col-span-2' : '');

/** The dashboard's widget grid: read-only, or — while customizing — sortable by drag & drop and keyboard. */
export function DashboardGrid({
  widgets,
  editing,
  onChange,
  render,
  after,
}: {
  widgets: ResolvedWidget[];
  editing: boolean;
  onChange: Dispatch<SetStateAction<ResolvedWidget[]>>;
  render: Render;
  after?: ReactNode;
}) {
  const visible = widgets.filter((w) => w.visible);
  const spans = widgetSpans(visible.map((w) => w.id));
  if (editing) return <EditableGrid widgets={widgets} onChange={onChange} render={render} />;
  return (
    <div className="mx-auto grid max-w-6xl gap-4 sm:gap-5 lg:grid-cols-2">
      {visible.map((w, i) => (
        <div key={w.id} className={cn('min-w-0', spanClass(spans[i]!))}>
          {render(w.id)}
        </div>
      ))}
      {after}
    </div>
  );
}

function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [reduced, setReduced] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

// the pointer decides first (mixed full / half widths make "closest center" jumpy); outside any tile → nearest
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCenter(args);
};

// auto-scroll only real scroll areas (the dashboard pane): the app shell is `overflow: hidden`, yet the
// document can still be scrolled from script, which would shove the whole layout off screen mid-drag
const scrollsByUser = (el: Element) => /(auto|scroll)/.test(getComputedStyle(el).overflowY);

type FocusTarget = { id: WidgetId; ctl: 'handle' | 'up' | 'down' | 'show' };

function EditableGrid({ widgets, onChange, render }: { widgets: ResolvedWidget[]; onChange: Dispatch<SetStateAction<ResolvedWidget[]>>; render: Render }) {
  const instructionsId = useId();
  const root = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [activeId, setActiveId] = useState<WidgetId | null>(null);
  const [message, setMessage] = useState('');
  const [focusAfter, setFocusAfter] = useState<FocusTarget | null>(null);
  const snapshot = useRef<ResolvedWidget[] | null>(null);
  const lastOver = useRef<string | null>(null);
  const latest = useRef(widgets);
  latest.current = widgets;

  const visible = widgets.filter((w) => w.visible);
  const hidden = widgets.filter((w) => !w.visible);
  const spans = widgetSpans(visible.map((w) => w.id));

  // moving a focused element in the DOM can drop focus: put it back on the control the person was using
  useLayoutEffect(() => {
    if (!focusAfter || !root.current) return;
    const find = (ctl: FocusTarget['ctl']) => root.current!.querySelector<HTMLElement>(`[data-widget-ctl="${focusAfter.id}:${ctl}"]`);
    const el = find(focusAfter.ctl);
    (el && !(el as HTMLButtonElement).disabled ? el : find('handle'))?.focus();
    setFocusAfter(null);
  }, [focusAfter, widgets]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // the handle is `touch-action: none`, so a short press is enough and the rest of the page still scrolls
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 8 } }),
  );

  const labelOf = (id: unknown) => latest.current.find((w) => w.id === id)?.label ?? 'Widżet';
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Podniesiono widżet ${labelOf(active.id)}.`,
    onDragOver: () => undefined,
    onDragEnd: ({ active }) => `Upuszczono. ${positionLabel(latest.current, String(active.id))}`,
    onDragCancel: ({ active }) => `Anulowano przenoszenie. ${labelOf(active.id)} wraca na swoje miejsce.`,
  };

  const step = (id: WidgetId, delta: -1 | 1, ctl: FocusTarget['ctl']) => {
    const next = moveVisibleWidget(latest.current, id, delta);
    if (next === latest.current) {
      setMessage(`${labelOf(id)} jest już ${delta < 0 ? 'pierwszy' : 'ostatni'}.`);
      return;
    }
    onChange(next);
    setMessage(positionLabel(next, id));
    setFocusAfter({ id, ctl });
  };

  const setVisible = (id: WidgetId, on: boolean) => {
    const next = latest.current.map((w) => (w.id === id ? { ...w, visible: on } : w));
    onChange(next);
    setMessage(on ? `Pokazano widżet ${labelOf(id)}. ${positionLabel(next, id)}` : `Ukryto widżet ${labelOf(id)}. Znajdziesz go w sekcji Ukryte widżety.`);
    setFocusAfter({ id, ctl: on ? 'handle' : 'show' });
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    snapshot.current = latest.current;
    lastOver.current = null;
    setActiveId(active.id as WidgetId);
  };
  // live reorder: the grid reflows under the pointer, so full / half widths always show their real place
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || over.id === active.id) {
      lastOver.current = null;
      return;
    }
    // after a swap of unequal sizes the pointer can land on the same tile again — don't swap it straight back
    if (lastOver.current === over.id) return;
    lastOver.current = String(over.id);
    onChange((cur) => reorderWidget(cur, String(active.id), String(over.id)));
  };
  const onDragEnd = ({ active }: DragEndEvent) => {
    setActiveId(null);
    snapshot.current = null;
    setMessage('');
    setFocusAfter({ id: active.id as WidgetId, ctl: 'handle' });
  };
  const onDragCancel = () => {
    if (snapshot.current) onChange(snapshot.current);
    snapshot.current = null;
    setActiveId(null);
  };

  const active = activeId ? widgets.find((w) => w.id === activeId) : undefined;
  const activeSpan = spans[visible.findIndex((w) => w.id === activeId)] ?? 'half';

  return (
    <div ref={root} className="mx-auto max-w-6xl">
      <p id={instructionsId} className="sr-only">
        Przeciągnij uchwyt myszą lub palcem. Z klawiatury: strzałka w górę lub w lewo przesuwa widżet wcześniej, strzałka w dół lub w prawo — dalej.
      </p>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {message}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        autoScroll={{ canScroll: scrollsByUser }}
        accessibility={{ announcements, screenReaderInstructions: { draggable: 'Przeciągnij uchwyt, aby zmienić kolejność widżetów.' } }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        {/* no strategy: tiles don't slide under the pointer, the grid itself reorders (see onDragOver) */}
        <SortableContext items={visible.map((w) => w.id)} strategy={() => null}>
          <ul aria-label="Widżety pulpitu" className="grid gap-4 sm:gap-5 lg:grid-cols-2">
            {visible.map((w, i) => (
              <SortableTile
                key={w.id}
                widget={w}
                span={spans[i]!}
                first={i === 0}
                last={i === visible.length - 1}
                describedBy={instructionsId}
                onStep={(delta, ctl) => step(w.id, delta, ctl)}
                onHide={() => setVisible(w.id, false)}
              >
                {render(w.id)}
              </SortableTile>
            ))}
            {visible.length === 0 && (
              <li className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted lg:col-span-2">Wszystkie widżety są ukryte. Pokaż któryś poniżej.</li>
            )}
          </ul>
        </SortableContext>
        <DragOverlay dropAnimation={reducedMotion ? null : { duration: 180, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }}>
          {active ? (
            <TileFrame widget={active} span={activeSpan} overlay>
              {render(active.id)}
            </TileFrame>
          ) : null}
        </DragOverlay>
      </DndContext>

      {hidden.length > 0 && (
        <section aria-labelledby={`${instructionsId}-hidden`} className="mt-6 rounded-xl border border-dashed border-border bg-surface-2/50 p-4">
          <h2 id={`${instructionsId}-hidden`} className="font-display text-sm font-bold">
            Ukryte widżety
          </h2>
          <p className="mt-0.5 text-xs text-muted">Pokazany widżet wraca na swoje poprzednie miejsce.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {hidden.map((w) => (
              <li key={w.id}>
                <Button size="sm" variant="secondary" icon={<Eye className="size-4" />} data-widget-ctl={`${w.id}:show`} aria-label={`Pokaż widżet ${w.label}`} onClick={() => setVisible(w.id, true)}>
                  {w.label}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function SortableTile({
  widget,
  span,
  first,
  last,
  describedBy,
  onStep,
  onHide,
  children,
}: {
  widget: ResolvedWidget;
  span: WidgetSpan;
  first: boolean;
  last: boolean;
  describedBy: string;
  onStep: (delta: -1 | 1, ctl: FocusTarget['ctl']) => void;
  onHide: () => void;
  children: ReactNode;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useSortable({ id: widget.id });
  // arrows on the handle move the widget (no "pick up" step to learn); dnd-kit only gets mouse / touch
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const delta = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (!delta) return;
    e.preventDefault();
    onStep(delta, 'handle');
  };
  return (
    <li ref={setNodeRef} className={cn('min-w-0', spanClass(span))}>
      <TileFrame
        widget={widget}
        span={span}
        placeholder={isDragging}
        handle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...listeners}
            onKeyDown={onKeyDown}
            data-widget-ctl={`${widget.id}:handle`}
            aria-label={`Przenieś widżet ${widget.label}`}
            aria-describedby={describedBy}
            className="grid size-9 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring active:cursor-grabbing sm:size-8"
          >
            <GripVertical className="size-4" />
          </button>
        }
        controls={
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              data-widget-ctl={`${widget.id}:up`}
              aria-label={`Przesuń wyżej: ${widget.label}`}
              title="Przesuń wyżej"
              disabled={first}
              onClick={() => onStep(-1, 'up')}
            >
              <ArrowUp className="size-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              data-widget-ctl={`${widget.id}:down`}
              aria-label={`Przesuń niżej: ${widget.label}`}
              title="Przesuń niżej"
              disabled={last}
              onClick={() => onStep(1, 'down')}
            >
              <ArrowDown className="size-4" />
            </Button>
            <Button size="sm" variant="ghost" icon={<EyeOff className="size-4" />} aria-label={`Ukryj widżet ${widget.label}`} onClick={onHide}>
              <span className="hidden sm:inline">Ukryj</span>
            </Button>
          </>
        }
      >
        {children}
      </TileFrame>
    </li>
  );
}

/**
 * Edit-mode chrome around a widget: a toolbar (handle, controls) over a clipped, non-interactive preview.
 * Phones get a compact list (name, no preview) so a whole dashboard fits on a screen or two while sorting;
 * on the two-column grid the toolbar says how wide the widget is instead of repeating the widget's own title.
 */
function TileFrame({
  widget,
  span,
  handle,
  controls,
  placeholder = false,
  overlay = false,
  children,
}: {
  widget: ResolvedWidget;
  span: WidgetSpan;
  handle?: ReactNode;
  controls?: ReactNode;
  placeholder?: boolean;
  overlay?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex h-full flex-col rounded-2xl border border-dashed p-1.5',
        placeholder ? 'border-accent/70 bg-accent-soft/50' : 'border-accent/45 bg-surface-2/60',
        overlay && 'cursor-grabbing border-solid bg-surface shadow-pop motion-safe:rotate-[0.4deg]',
      )}
    >
      <div className={cn('flex items-center gap-1', placeholder && 'invisible')}>
        {handle ?? (
          <span className="grid size-9 shrink-0 place-items-center text-muted sm:size-8" aria-hidden>
            <GripVertical className="size-4" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-display text-sm font-bold lg:sr-only">{widget.label}</span>
        <span className="hidden min-w-0 flex-1 truncate text-xs text-muted lg:block">{span === 'full' ? 'Pełna szerokość' : 'Pół szerokości'}</span>
        {controls}
      </div>
      {/* a preview, not the live widget: no focus, clicks or screen-reader noise while arranging */}
      <div inert className={cn('pointer-events-none mt-1.5 hidden max-h-52 select-none overflow-hidden rounded-xl mask-b-from-55% sm:block', placeholder && 'invisible')}>
        {children}
      </div>
    </div>
  );
}
