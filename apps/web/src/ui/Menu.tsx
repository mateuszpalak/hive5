import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from './cn';
import { usePresence } from './motion';

export interface MenuItemAction {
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
  trigger: (props: { onClick: () => void; 'aria-haspopup': 'menu'; 'aria-expanded': boolean; ref: (el: HTMLElement | null) => void }) => ReactElement;
  items: MenuItem[];
  align?: 'start' | 'end' | 'beside';
  className?: string;
}

export const MENU_SHEET_QUERY = '(max-width: 639px)';

export const MENU_SURFACE = 'rounded-lg border border-line-strong bg-island p-1 text-sm text-ink shadow-float';

export const MENU_ROW = 'flex min-h-8 w-full items-center gap-2.5 rounded-sm px-2 py-1 text-left outline-none disabled:opacity-50 pointer-coarse:min-h-touch';

export const MENU_SEPARATOR = 'mx-1.5 my-1 h-px bg-line';

export const MENU_LABEL = 'px-2 pt-1 pb-0.5 text-xs font-medium text-subtle';

const SHEET_ROW = 'flex min-h-12 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[15px] outline-none disabled:opacity-50';

interface MenuRowsProps {
  items: MenuItem[];
  sheet: boolean;
  active: number;
  setActive: (i: number) => void;
  choose: (run: () => void) => void;
}

function MenuRows({ items, sheet, active, setActive, choose }: MenuRowsProps) {
  return items.map((it, i) => {
    if (it.type === 'separator') return <div key={i} role="separator" className={sheet ? 'mx-3 my-1 h-px bg-line' : MENU_SEPARATOR} />;
    if (it.type === 'label')
      return (
        <div key={i} className={sheet ? 'px-3 pt-2 pb-1 text-xs font-medium text-subtle' : MENU_LABEL}>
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
        onClick={() => choose(it.onSelect)}
        className={cn(sheet ? SHEET_ROW : MENU_ROW, active === i && 'bg-selected', it.danger ? 'text-danger' : 'text-ink', it.action && (sheet ? 'pr-14' : 'pr-9 pointer-coarse:pr-12'))}
      >
        {it.icon && <span className={cn('grid shrink-0 place-items-center', it.danger ? 'text-danger' : 'text-muted', sheet ? '[&>svg]:size-[18px]' : '[&>svg]:size-3.5')}>{it.icon}</span>}
        <span className="min-w-0 flex-1">{it.label}</span>
        {it.hint && <span className="shrink-0 text-xs text-subtle [&>svg]:size-3.5">{it.hint}</span>}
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
          onClick={() => choose(action.onSelect)}
          className={cn(
            'absolute top-1/2 right-1 grid -translate-y-1/2 place-items-center rounded-sm text-muted hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&>svg]:size-4',
            sheet ? 'size-11' : 'size-control-sm',
            action.danger ? 'hover:text-danger' : 'hover:text-ink',
          )}
        >
          {action.icon}
        </button>
      </div>
    );
  });
}

export function Menu({ trigger, items, align = 'start', className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number; above: boolean }>({ top: 0, left: 0, minWidth: 0, above: false });
  const triggerEl = useRef<HTMLElement | null>(null);
  const sheet = useMediaQuery(MENU_SHEET_QUERY);
  const presence = usePresence<HTMLDivElement>(open);
  const menuEl = presence.ref;
  const actionable = items.map((it, i) => ((it.type ?? 'item') === 'item' && !(it as { disabled?: boolean }).disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    if (!open || sheet || !triggerEl.current) return;
    const r = triggerEl.current.getBoundingClientRect();
    const width = menuEl.current?.offsetWidth ?? 200;
    const height = menuEl.current?.offsetHeight ?? 0;
    if (align === 'beside') {
      setPos({ top: Math.max(8, Math.min(r.bottom - height, window.innerHeight - height - 8)), left: Math.min(r.right + 16, window.innerWidth - width - 8), minWidth: 0, above: true });
      return;
    }
    const left = align === 'end' ? Math.max(8, r.right - width) : Math.min(r.left, window.innerWidth - width - 8);
    const above = r.bottom + 4 + height > window.innerHeight;
    const top = above ? Math.max(8, r.top - height - 4) : r.bottom + 4;
    setPos({ top, left, minWidth: r.width, above });
  }, [open, align, menuEl, sheet]);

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

  const choose = (run: () => void) => {
    setOpen(false);
    run();
  };
  const rows = <MenuRows items={items} sheet={sheet} active={active} setActive={setActive} choose={choose} />;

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
          sheet ? (
            <div ref={menuEl} className="fixed inset-0 z-50 flex flex-col justify-end">
              <div data-state={presence.state} className="absolute inset-0 motion-fade bg-scrim" aria-hidden onClick={() => setOpen(false)} />
              <div
                role="menu"
                data-state={presence.state}
                inert={!open}
                className="relative flex max-h-[85dvh] motion-sheet flex-col overflow-y-auto rounded-t-2xl border-t border-line-strong bg-bg px-2 pt-2 pb-[max(1.75rem,env(safe-area-inset-bottom))] text-ink shadow-dialog"
              >
                <span aria-hidden className="mx-auto mt-1 mb-2.5 h-1 w-9 shrink-0 rounded-full bg-line-strong" />
                {rows}
              </div>
            </div>
          ) : (
            <div
              ref={menuEl}
              role="menu"
              data-state={presence.state}
              inert={!open}
              style={{ top: pos.top, left: pos.left, minWidth: Math.max(180, pos.minWidth) }}
              className={cn('fixed z-50', MENU_SURFACE, pos.above ? 'motion-pop' : 'motion-drop', className)}
            >
              {rows}
            </div>
          ),
          document.body,
        )}
    </>
  );
}
