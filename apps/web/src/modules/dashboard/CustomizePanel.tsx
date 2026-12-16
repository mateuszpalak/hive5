import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { closestCenter, DndContext, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, cn, Switch, toast } from '@/ui';
import { dashboardSettingsOf, dashboardWrite, moveWidget, unknownWidgets, reorderWidget, resolveWidgets, type ResolvedWidget } from './logic';
import { dashboardMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const key = (list: ResolvedWidget[]) => list.map((w) => `${w.id}:${w.visible ? 1 : 0}`).join(',');

export function DashboardCustomizePanel() {
  const { t } = dashboardMessages.useT();
  const { settings, updateSettings } = useSession();
  const dash = dashboardSettingsOf(settings);
  const saved = resolveWidgets(dash);
  const [list, setList] = useState(saved);
  const [announce, setAnnounce] = useState('');
  const savedKey = key(saved);
  useEffect(() => setList(saved), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key stands for `saved`

  const apply = (next: ResolvedWidget[]) => {
    if (key(next) === key(list)) return;
    setList(next);
    void updateSettings({ dashboard: dashboardWrite(settings, { widgets: [...next.map((w) => ({ id: w.id, visible: w.visible })), ...unknownWidgets(dash)] }) }).catch((err: unknown) =>
      toast.error(t('customize.saveFailed'), { description: errorMessage(err) }),
    );
  };
  const move = (index: number, delta: -1 | 1) => {
    const next = moveWidget(list, index, delta);
    if (next === list) {
      setAnnounce(t(delta < 0 ? 'customize.alreadyFirst' : 'customize.alreadyLast', { label: list[index]!.label }));
      return;
    }
    apply(next);
    setAnnounce(t('customize.position', { label: list[index]!.label, index: index + delta + 1, total: list.length }));
  };

  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const next = reorderWidget(list, String(active.id), String(over.id));
    apply(next);
    const at = next.findIndex((w) => w.id === active.id);
    setAnnounce(t('customize.position', { label: next[at]!.label, index: at + 1, total: next.length }));
  };
  const allHidden = !list.some((w) => w.visible);

  return (
    <section aria-label={t('customize.title')} className="space-y-3">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={list.map((w) => w.id)} strategy={verticalListSortingStrategy}>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
            {list.map((w, i) => (
              <Row
                key={w.id}
                widget={w}
                first={i === 0}
                last={i === list.length - 1}
                onMove={(delta) => move(i, delta)}
                onVisible={(visible) => apply(list.map((x) => (x.id === w.id ? { ...x, visible } : x)))}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {allHidden && <p className="text-xs text-muted">{t('customize.allHidden')}</p>}
      <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => apply(resolveWidgets(undefined))}>
        {t('customize.reset')}
      </Button>
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
    </section>
  );
}

function Row({ widget: w, first, last, onMove, onVisible }: { widget: ResolvedWidget; first: boolean; last: boolean; onMove: (delta: -1 | 1) => void; onVisible: (visible: boolean) => void }) {
  const { t } = dashboardMessages.useT();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: w.id });
  const handle = useRef<HTMLButtonElement | null>(null);
  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    onMove(e.key === 'ArrowUp' ? -1 : 1);
    requestAnimationFrame(() => handle.current?.focus());
  };
  return (
    <li
      ref={setNodeRef}
      style={{ transform: transform ? `translate3d(0, ${Math.round(transform.y)}px, 0)` : undefined, transition }}
      className={cn('flex items-center gap-1 bg-surface py-1 pr-2 pl-1', isDragging && 'relative z-10 shadow-pop')}
    >
      <button
        ref={(el) => {
          handle.current = el;
          setActivatorNodeRef(el);
        }}
        type="button"
        {...attributes}
        {...listeners}
        onKeyDown={onHandleKey}
        aria-label={t('customize.move', { label: w.label })}
        aria-roledescription={t('customize.handle')}
        className="grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring active:cursor-grabbing"
      >
        <GripVertical className="size-4" aria-hidden />
      </button>
      <span className={cn('min-w-0 flex-1 truncate text-sm', !w.visible && 'text-muted')}>{w.label}</span>
      <Button size="icon-sm" variant="ghost" aria-label={t('customize.up', { label: w.label })} disabled={first} onClick={() => onMove(-1)}>
        <ArrowUp className="size-4" />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={t('customize.down', { label: w.label })} disabled={last} onClick={() => onMove(1)}>
        <ArrowDown className="size-4" />
      </Button>
      <Switch checked={w.visible} onChange={onVisible} label={t('customize.show', { label: w.label })} />
    </li>
  );
}
