import { forwardRef, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/ui';

/**
 * Slots of the desktop top bar (the window's title-bar row). Screens put content there while they
 * are mounted with `<TopBarSlot name="…">`:
 *  - `center`:      title / tabs of the open screen (e.g. DM conversation tabs, browser-tab style);
 *  - `actions`:     page actions on the right.
 * There is no right sidebar (D61): a screen's secondary content lives on the page, in its "…" menu
 * or in a dialog, not in a slot.
 * The bar is desktop-only (md+): on phones nothing renders, so keep a phone fallback in the page.
 * NOTE: no import of './modules' here: '@/shell' re-exports it.
 */
export type TopBarSlotName = 'center' | 'actions';

const targets = new Map<TopBarSlotName, HTMLElement>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** ref callback of the slot element in the top bar */
export function registerTopBarSlot(name: TopBarSlotName): (el: HTMLElement | null) => void {
  return (el) => {
    if (el) targets.set(name, el);
    else targets.delete(name);
    listeners.forEach((l) => l());
  };
}

/** Renders `children` into a slot of the desktop top bar (nothing while the bar isn't mounted). */
export function TopBarSlot({ name, children }: { name: TopBarSlotName; children: ReactNode }) {
  const target = useSyncExternalStore(
    subscribe,
    () => targets.get(name) ?? null,
    () => null,
  );
  return target ? createPortal(children, target) : null;
}

/** Icon button styled for the top bar (the theme-following window chrome). Give it an `aria-label`. */
export const TopBarButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }>(function TopBarButton({ className, active, type = 'button', ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      {...rest}
      className={cn(
        'grid size-control-md shrink-0 place-items-center rounded-md text-sidebar-muted transition-colors [&>svg]:size-4',
        'hover:bg-hover hover:text-sidebar-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        'disabled:pointer-events-none disabled:opacity-40',
        active && 'bg-selected text-sidebar-ink',
        className,
      )}
    />
  );
});
