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
  /** "Search agents…": the verb, the plural noun, an ellipsis */
  placeholder: string;
  /** the accessible name ("Search agents") */
  label: string;
  /** a longer explanation (what the search looks at), shown as the field's tooltip */
  hint?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}

/**
 * The one search field of a list view (`h-control-md`: 28 px, 40 on touch; a faint fill and a hairline): a magnifier, the
 * placeholder "Search <things>…", a clear button while there is text, and Esc clears it (a second
 * Esc, on an empty field, goes on to whatever else listens: a dialog, the page). Filtering, the
 * debounce and the URL stay with the view: this field only reports the text.
 */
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

/** how far the toolbar's row reaches: the same max width as the list below it and the page header */
export type SectionToolbarWidth = PageWidth;
const WIDTH = PAGE_WIDTH;

export interface SectionToolbarProps {
  /** the search field on the left (omit on a view that only filters) */
  search?: SearchFieldProps;
  /** filters and segmented controls after the search (a default `Select`, pill `Tabs` for a small set of choices) */
  filters?: ReactNode;
  /** actions on the right (a default `Button` / `size="icon"`, a "…" `Menu`): the row is one height (`h-control-md`) */
  actions?: ReactNode;
  /** a second row: active filter chips, a result count, a note about the search mode */
  below?: ReactNode;
  /** match the list's max width so the field lines up with the content (default `wide`, max-w-6xl) */
  width?: SectionToolbarWidth;
  className?: string;
}

/**
 * The search / filter / actions row of a list view, right under the section's tabs (`NavTabs`),
 * the same on every screen: a band on the content plane (no frame of its own, the tabs' hairline sits
 * above it) that stays at the top while the list scrolls (`sticky`; on a screen whose list scrolls
 * in its own box it simply sits above it).
 * The search is on the left (full width on a phone), filters follow it, actions sit on the right.
 * From `sm` up everything wraps and nothing scrolls sideways. On a phone the filters are one line
 * that scrolls sideways inside itself (a fade and a chevron at the clipped edge, the selected pill
 * kept in view), next to the actions when they fit, so many filters never stack into rows.
 * See docs/DESIGN.md.
 */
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

/**
 * An active filter: a selected pill (`Tabs`, `aria-selected`) or a control a view marks as narrowing the
 * list (`data-filter-active`, e.g. a `Select` off its "all" value). The row keeps it in view on a phone.
 */
const ACTIVE_FILTER = '[aria-selected="true"], [data-filter-active]';

/** scroll a sideways-scrolling row (not the page) so `item` is in view, 32 px clear of the edge fade */
function scrollIntoRow(row: HTMLElement, item: Element) {
  if (row.scrollWidth <= row.clientWidth) return;
  const box = row.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.left < box.left) row.scrollLeft = Math.max(0, row.scrollLeft - (box.left - r.left + 32));
  else if (r.right > box.right) row.scrollLeft += r.right - box.right + 32;
}

/**
 * The toolbar's filters. From `sm` up: a wrapping row, as before. On a phone: one line that scrolls
 * sideways (never the page) with the edge fades of `NavTabs`. Under a search it takes its own line
 * (`ownLine`); without one it is at least 10 rem wide and shares the line with the actions when they
 * fit. Its items keep their natural width there (no squeezed selects, no pill row scrolling inside
 * the row). A row whose filters are all hidden on a phone (`hidden sm:block`) takes no space.
 */
function FilterRow({ ownLine, children }: { ownLine: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { edges, measure, nudge } = useScrollEdges(ref);
  const seen = useRef<{ active: Element[]; width: number }>({ active: [], width: 0 });
  // keep the active filter in view on mount and when it changes (a link to `?filter=…`, a pick) or the
  // row's content does (counters arriving widen the pills); only the row scrolls, never the page
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = [...el.querySelectorAll(ACTIVE_FILTER)];
    const prev = seen.current;
    const sameSet = active.length === prev.active.length && active.every((a, i) => a === prev.active[i]);
    if (sameSet && el.scrollWidth === prev.width) return;
    seen.current = { active, width: el.scrollWidth };
    // the filter that just turned active wins; otherwise (mount, a resize) the first active one
    const target = active.find((a) => !prev.active.includes(a)) ?? active[0];
    if (target) scrollIntoRow(el, target);
    measure();
  });
  return (
    // -mx-1 / -my-1 p-1 on a phone: room for the focus ring inside the scroll box, the first filter still
    // on the edge, the fades over the whole clipped box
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
