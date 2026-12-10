import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from './cn';
import { Input } from './Input';
import { uiMessages } from './messages';
import { PAGE_WIDTH, type PageWidth } from './page-width';
import { ScrollEdges, useScrollEdges } from './ScrollEdges';

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}

export function SearchField({ value, onChange, placeholder, label, hint, disabled, autoFocus, className }: SearchFieldProps) {
  const ref = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange('');
    ref.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape' || !value) return;
    e.preventDefault();
    e.stopPropagation();
    onChange('');
  };
  return (
    <div role="search" className={cn('relative min-w-0', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
      <Input
        ref={ref}
        type="search"
        controlSize="md"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={label}
        title={hint}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        className="border-border bg-fill pr-8 pl-8 hover:border-border-strong focus:bg-surface [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
      />
      {value && !disabled && (
        <button
          type="button"
          onClick={clear}
          aria-label={uiMessages.t('search.clear')}
          title={uiMessages.t('search.clear')}
          className="absolute inset-y-0 right-0 grid w-8 place-items-center rounded-r-lg text-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none"
        >
          <X className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}

export type SectionToolbarWidth = PageWidth;
const WIDTH = PAGE_WIDTH;

export interface SectionToolbarProps {
  search?: SearchFieldProps;
  filters?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  width?: SectionToolbarWidth;
  className?: string;
}

export function SectionToolbar({ search, filters, actions, below, width = 'wide', className }: SectionToolbarProps) {
  return (
    <div data-section-toolbar className={cn('sticky top-0 z-10 shrink-0 bg-bg/95 py-3 backdrop-blur', className)}>
      <div className={cn('mx-auto flex w-full flex-wrap items-center gap-2 px-4 sm:px-6', WIDTH[width])}>
        {search && <SearchField {...search} className={cn('flex-1 basis-48 sm:max-w-xs', search.className)} />}
        {filters && <FilterRow ownLine={!!search}>{filters}</FilterRow>}
        {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      {below && <div className={cn('mx-auto mt-2 w-full px-4 empty:hidden sm:px-6', WIDTH[width])}>{below}</div>}
    </div>
  );
}

const ACTIVE_FILTER = '[aria-selected="true"], [data-filter-active]';

function scrollIntoRow(row: HTMLElement, item: Element) {
  if (row.scrollWidth <= row.clientWidth) return;
  const box = row.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.left < box.left) row.scrollLeft = Math.max(0, row.scrollLeft - (box.left - r.left + 32));
  else if (r.right > box.right) row.scrollLeft += r.right - box.right + 32;
}

function FilterRow({ ownLine, children }: { ownLine: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { edges, measure, nudge } = useScrollEdges(ref);
  const seen = useRef<{ active: Element[]; width: number }>({ active: [], width: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = [...el.querySelectorAll(ACTIVE_FILTER)];
    const prev = seen.current;
    const sameSet = active.length === prev.active.length && active.every((a, i) => a === prev.active[i]);
    if (sameSet && el.scrollWidth === prev.width) return;
    seen.current = { active, width: el.scrollWidth };
    const target = active.find((a) => !prev.active.includes(a)) ?? active[0];
    if (target) scrollIntoRow(el, target);
    measure();
  });
  return (
    <div
      data-filter-row
      className={cn('relative min-w-0 max-sm:-mx-1 max-sm:flex-1 max-sm:[&:not(:has(>[data-filter-scroll]>:not(.hidden)))]:hidden', ownLine ? 'max-sm:basis-full' : 'max-sm:basis-40')}
    >
      <div
        ref={ref}
        data-filter-scroll
        className="flex min-w-0 flex-wrap items-center gap-2 max-sm:-my-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:p-1 max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden max-sm:[&>*]:max-w-none max-sm:[&>*]:shrink-0"
      >
        {children}
      </div>
      <ScrollEdges edges={edges} onNudge={nudge} className="sm:hidden" />
    </div>
  );
}
