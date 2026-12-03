import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { dateTimeFormat } from '@/shell';
import { Button, cn, usePresence } from '@/ui';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

/** "YYYY-MM-DD" of a local date */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function parseYmd(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const LONG = () => dateTimeFormat({ weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
const MONTH = () => dateTimeFormat({ month: 'long', year: 'numeric' });
const DAY_NAME = () => dateTimeFormat({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// Monday first, two-letter calendar headings (Intl gives uneven "czw", "niedz" in Polish)
const WEEKDAYS = () => t('weekdays').split(' ');

/** "pt., 12 grudnia 2026" (Fri, 12 December 2026): the due date as the field shows it */
export function dueDateLabel(v: string): string {
  const d = parseYmd(v);
  return d ? LONG().format(d) : '';
}

/** the 6×7 grid of days around `month` (Monday first) */
function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/**
 * Due date picker in Polish: the field shows "pt., 12 grudnia 2026", the popover has quick picks
 * and a month calendar (Monday first). Value is "YYYY-MM-DD" or "" (no due date).
 */
export function DueDateField({
  value,
  onChange,
  id,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  className?: string;
  /** without a <label for={id}>: names the field (the chosen date is appended) */
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  const [open, setOpen] = useState(false);
  const presence = usePresence<HTMLDivElement>(open);
  const selected = parseYmd(value);
  const today = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [month, setMonth] = useState(() => selected ?? today);
  const [focus, setFocus] = useState<Date>(() => selected ?? today);
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const dialogId = useId();

  useEffect(() => {
    if (!open) return;
    const start = parseYmd(value) ?? new Date();
    setMonth(start);
    setFocus(start);
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // keep DOM focus on the focused day while navigating with the keyboard
  useEffect(() => {
    if (open && grid.current?.contains(document.activeElement)) grid.current.querySelector<HTMLButtonElement>(`[data-day="${ymd(focus)}"]`)?.focus();
  }, [focus, open]);

  const pick = (d: Date | null) => {
    onChange(d ? ymd(d) : '');
    setOpen(false);
  };
  const move = (d: Date) => {
    setFocus(d);
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) setMonth(d);
  };
  const onGridKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      move(addDays(focus, step));
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      move(new Date(focus.getFullYear(), focus.getMonth() + (e.key === 'PageUp' ? -1 : 1), focus.getDate()));
    }
  };

  const quick: { label: string; date: Date }[] = [
    { label: t('today'), date: today },
    { label: t('tomorrow'), date: addDays(today, 1) },
    { label: t('inAWeek'), date: addDays(today, 7) },
  ];

  return (
    <div
      ref={root}
      className={cn('relative', className)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          root.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      }}
    >
      <button
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-describedby={describedBy}
        aria-label={ariaLabel ? `${ariaLabel}: ${selected ? dueDateLabel(value) : t('none')}` : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex h-full min-h-control-sm w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 text-left text-sm text-fg transition-colors focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
      >
        <CalendarDays className="size-4 shrink-0 text-muted" />
        <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-subtle')}>{selected ? dueDateLabel(value) : t('noDueDate')}</span>
      </button>
      {selected && (
        <button
          type="button"
          aria-label={t('removeDueDate')}
          title={t('removeDueDate')}
          onClick={() => pick(null)}
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      )}
      {presence.mounted && (
        <div
          ref={presence.ref}
          id={dialogId}
          role="dialog"
          data-state={presence.state}
          inert={!open}
          aria-label={t('pickADueDate')}
          className="absolute top-full right-0 z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] motion-drop rounded-xl border border-border bg-surface p-3 shadow-pop"
        >
          <div className="mb-3 flex flex-wrap gap-1.5">
            {quick.map((q) => (
              <Button key={q.label} variant="outline" size="sm" className="px-2.5 text-xs" onClick={() => pick(q.date)}>
                {q.label}
              </Button>
            ))}
          </div>
          <div className="mb-1 flex items-center justify-between">
            <Button variant="ghost" size="icon-sm" aria-label={t('previousMonth')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-sm font-semibold first-letter:uppercase" aria-live="polite">
              {MONTH().format(month)}
            </span>
            <Button variant="ghost" size="icon-sm" aria-label={t('nextMonth')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <div ref={grid} role="group" aria-label={MONTH().format(month)} className="grid grid-cols-7 gap-0.5 text-center" onKeyDown={onGridKey}>
            {WEEKDAYS().map((w) => (
              <span key={w} aria-hidden className="py-1 text-[11px] font-medium text-subtle">
                {w}
              </span>
            ))}
            {monthGrid(month).map((d) => {
              const key = ymd(d);
              const inMonth = d.getMonth() === month.getMonth();
              const isSel = value === key;
              const isToday = ymd(today) === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-day={key}
                  tabIndex={key === ymd(focus) ? 0 : -1}
                  aria-pressed={isSel}
                  aria-label={DAY_NAME().format(d)}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => pick(d)}
                  className={cn(
                    'grid h-8 place-items-center rounded-md text-sm tabular-nums transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none',
                    !inMonth && 'text-subtle',
                    isToday && !isSel && 'font-semibold text-accent-hover dark:text-accent',
                    isSel && 'bg-accent font-semibold text-accent-fg hover:bg-accent',
                  )}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
