import { forwardRef, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/ui';

export type TopBarSlotName = 'center' | 'actions';

const targets = new Map<TopBarSlotName, HTMLElement>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerTopBarSlot(name: TopBarSlotName): (el: HTMLElement | null) => void {
  return (el) => {
    if (el) targets.set(name, el);
    else targets.delete(name);
    listeners.forEach((l) => l());
  };
}

export function TopBarSlot({ name, children }: { name: TopBarSlotName; children: ReactNode }) {
  const target = useSyncExternalStore(
    subscribe,
    () => targets.get(name) ?? null,
    () => null,
  );
  return target ? createPortal(children, target) : null;
}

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
