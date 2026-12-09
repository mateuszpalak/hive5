import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';
import { usePresence } from './motion';

/** a second, smaller action at the end of an item's row (e.g. delete an entry of a list) */
export interface MenuItemAction {
  /** accessible name and tooltip */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

export type MenuItem =
  | { type?: 'item'; label: ReactNode; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: ReactNode; action?: MenuItemAction }
  | { type: 'separator' }
  | { type: 'label'; label: ReactNode };

export interface MenuProps {
  /** render-prop trigger; spread the props on a button */
  trigger: (props: { onClick: () => void; 'aria-haspopup': 'menu'; 'aria-expanded': boolean; ref: (el: HTMLElement | null) => void }) => ReactElement;
  items: MenuItem[];
  align?: 'start' | 'end';
  className?: string;
}

/** Dropdown menu with keyboard navigation (↑/↓/Enter/Esc), rendered in a portal; it drops out of its trigger (or rises, when it opens above it). */
export function Menu({ trigger, items, align = 'start', className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number; above: boolean }>({ top: 0, left: 0, minWidth: 0, above: false });
  const triggerEl = useRef<HTMLElement | null>(null);
  const presence = usePresence<HTMLDivElement>(open);
  const menuEl = presence.ref;
  const actionable = items.map((it, i) => ((it.type ?? 'item') === 'item' && !(it as { disabled?: boolean }).disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    if (!open || !triggerEl.current) return;
    const r = triggerEl.current.getBoundingClientRect();
    const width = menuEl.current?.offsetWidth ?? 200;
    const left = align === 'end' ? Math.max(8, r.right - width) : Math.min(r.left, window.innerWidth - width - 8);
    const height = menuEl.current?.offsetHeight ?? 0;
    const above = r.bottom + 4 + height > window.innerHeight;
    const top = above ? Math.max(8, r.top - height - 4) : r.bottom + 4;
    setPos({ top, left, minWidth: r.width, above });
  }, [open, align, menuEl]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!menuEl.current?.contains(e.target as Node) && !triggerEl.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerEl.current?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = actionable.indexOf(active);
        const next = e.key === 'ArrowDown' ? actionable[(idx + 1) % actionable.length] : actionable[(idx - 1 + actionable.length) % actionable.length];
        setActive(next ?? -1);
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        const it = items[active];
        if (it && (it.type ?? 'item') === 'item') {
          setOpen(false);
          (it as { onSelect: () => void }).onSelect();
        }
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, active, actionable, items, menuEl]);

  return (
    <>
      {trigger({
        onClick: () => {
          setOpen((o) => !o);
          setActive(-1);
        },
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        ref: (el) => (triggerEl.current = el),
      })}
      {presence.mounted &&
        createPortal(
          <div
            ref={menuEl}
            role="menu"
            data-state={presence.state}
            inert={!open}
            style={{ top: pos.top, left: pos.left, minWidth: Math.max(180, pos.minWidth) }}
            className={cn('fixed z-50 rounded-3xl border border-border bg-surface p-1.5 text-sm shadow-pop', pos.above ? 'motion-pop' : 'motion-drop', className)}
          >
            {items.map((it, i) => {
              if (it.type === 'separator') return <div key={i} className="my-1 h-px bg-border" />;
              if (it.type === 'label')
                return (
                  <div key={i} className="px-2.5 pt-2 pb-1 text-xs font-medium text-subtle">
                    {it.label}
                  </div>
                );
              const row = (
                <button
                  key={i}
                  role="menuitem"
                  type="button"
                  disabled={it.disabled}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => {
                    setOpen(false);
                    it.onSelect();
                  }}
                  className={cn(
                    'flex min-h-8 w-full items-center gap-2 rounded-[10px] px-2.5 py-1 text-left disabled:opacity-50 pointer-coarse:min-h-control-md',
                    active === i && 'bg-hover',
                    it.danger ? 'text-danger' : 'text-fg',
                    it.action && 'pr-9 pointer-coarse:pr-12',
                  )}
                >
                  {it.icon && <span className="text-muted [&>svg]:size-4">{it.icon}</span>}
                  <span className="flex-1">{it.label}</span>
                  {it.hint && <span className="text-xs text-subtle">{it.hint}</span>}
                </button>
              );
              if (!it.action) return row;
              const action = it.action;
              return (
                <div key={i} role="none" className="relative">
                  {row}
                  <button
                    type="button"
                    aria-label={action.label}
                    title={action.label}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => {
                      setOpen(false);
                      action.onSelect();
                    }}
                    className={cn(
                      'absolute top-1/2 right-1 grid size-control-sm -translate-y-1/2 place-items-center rounded-lg text-muted hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&>svg]:size-4',
                      action.danger ? 'hover:text-danger' : 'hover:text-fg',
                    )}
                  >
                    {action.icon}
                  </button>
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
