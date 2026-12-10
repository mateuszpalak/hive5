import { useRef, useState, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type MutableRefObject, type ReactNode, type Ref } from 'react';
import { Ellipsis } from 'lucide-react';
import { Button } from './Button';
import { Menu, type MenuItem } from './Menu';
import { cn } from './cn';

export type RowDelta = -1 | 1;

export interface RowKeys {
  onActivate?: () => void;
  onExpand?: (row: HTMLElement) => void;
  onCollapse?: (row: HTMLElement) => void;
  onMenu?: () => void;
  onRename?: () => void;
  onMove?: (delta: RowDelta) => void;
  moveAxes?: 'vertical' | 'both';
}

export const rowMenuOpen = () => typeof document !== 'undefined' && !!document.querySelector('[role="menu"]');

function moveDelta(key: string, axes: RowKeys['moveAxes']): RowDelta | null {
  if (key === 'ArrowUp' || (axes === 'both' && key === 'ArrowLeft')) return -1;
  if (key === 'ArrowDown' || (axes === 'both' && key === 'ArrowRight')) return 1;
  return null;
}

export function handleRowKey(e: KeyboardEvent<HTMLElement>, keys: RowKeys): void {
  const row = e.currentTarget;
  const run = (action: () => void) => {
    e.preventDefault();
    action();
  };
  const { onActivate, onExpand, onCollapse, onMenu, onRename, onMove } = keys;
  const delta = e.altKey ? moveDelta(e.key, keys.moveAxes) : null;
  if ((e.key === 'Enter' || e.key === ' ') && onActivate) run(onActivate);
  else if (((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') && onMenu) run(onMenu);
  else if (e.key === 'F2' && onRename) run(onRename);
  else if (delta !== null && onMove) {
    run(() => {
      onMove(delta);
      requestAnimationFrame(() => row.focus());
    });
  } else if (e.key === 'ArrowRight' && onExpand) run(() => onExpand(row));
  else if (e.key === 'ArrowLeft' && onCollapse) run(() => onCollapse(row));
}

export function handleTreeRowKey(e: KeyboardEvent<HTMLElement>, keys: RowKeys): void {
  if (e.target !== e.currentTarget || rowMenuOpen()) return;
  handleRowKey(e, keys);
}

export function useRowMenu(items?: MenuItem[]) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const has = !!items && items.length > 0;
  const open = () => ref.current?.click();
  const onContextMenu = (e: MouseEvent) => {
    if (!has) return;
    e.preventDefault();
    open();
  };
  return { ref, has, open, onContextMenu };
}

export interface RowMenuProps {
  items: MenuItem[];
  buttonRef: MutableRefObject<HTMLButtonElement | null>;
  label: string;
  title?: string;
  variant?: 'plain' | 'ghost';
  className?: string;
  wrapClassName?: string;
  isolate?: boolean;
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function RowMenu({ items, buttonRef, label, title = label, variant = 'plain', className, wrapClassName, isolate = true }: RowMenuProps) {
  return (
    <span className={wrapClassName} {...(isolate ? { onClick: stop, onMouseDown: stop, onTouchStart: stop } : {})}>
      <Menu
        align="end"
        items={items}
        trigger={(p) => {
          const ref = (el: HTMLButtonElement | null) => {
            p.ref(el);
            buttonRef.current = el;
          };
          return variant === 'ghost' ? (
            <Button {...p} ref={ref} size="icon-sm" variant="ghost" aria-label={label} title={title} className={className}>
              <Ellipsis className="size-4" />
            </Button>
          ) : (
            <button {...p} ref={ref} type="button" tabIndex={-1} aria-label={label} title={title} className={className}>
              <Ellipsis className="size-3.5" />
            </button>
          );
        }}
      />
    </span>
  );
}

export interface RenameInputProps {
  initial: string;
  label: string;
  onDone: (name: string | null) => void;
  className?: string;
}

export function RenameInput({ initial, label, onDone, className }: RenameInputProps) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <input
      autoFocus
      aria-label={label}
      maxLength={40}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onClick={stop}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(value.trim() || null);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(value.trim() || null)}
      className={className}
    />
  );
}

export interface TreeRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onKeyDown' | 'onContextMenu'> {
  ref?: Ref<HTMLDivElement>;
  level: number;
  label: ReactNode;
  icon?: ReactNode;
  iconInherit?: boolean;
  trailing?: ReactNode;
  active?: boolean;
  muted?: boolean;
  keys?: RowKeys;
  menu?: MenuItem[];
  menuLabel?: string;
  menuTitle?: string;
}

export function TreeRow(props: TreeRowProps) {
  const { ref, level, label, icon, iconInherit, trailing, active, muted, keys, menu, menuLabel = '', menuTitle, className, ...rest } = props;
  const rowMenu = useRowMenu(menu);
  return (
    <div
      ref={ref}
      role="treeitem"
      aria-level={level}
      tabIndex={-1}
      {...rest}
      onKeyDown={(e) => handleTreeRowKey(e, { ...(rowMenu.has ? { onMenu: rowMenu.open } : {}), ...keys })}
      onContextMenu={rowMenu.onContextMenu}
      className={cn(
        'group/row flex w-full cursor-pointer items-center gap-2 min-h-control-md rounded-lg px-2 py-0.5 text-left text-sm transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'bg-selected text-sidebar-ink' : 'hover:bg-hover',
        muted && !active && 'text-sidebar-muted',
        className,
      )}
    >
      {icon && <span className={cn('flex size-5 shrink-0 items-center justify-center [&>svg]:size-4', !iconInherit && 'text-sidebar-muted')}>{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
      {menu && rowMenu.has && (
        <RowMenu
          items={menu}
          buttonRef={rowMenu.ref}
          label={menuLabel}
          {...(menuTitle ? { title: menuTitle } : {})}
          wrapClassName="-mr-1 flex"
          className="hidden size-5 place-items-center rounded text-sidebar-muted group-hover/row:grid hover:bg-sidebar-ink/10 hover:text-sidebar-ink aria-expanded:grid pointer-coarse:grid"
        />
      )}
    </div>
  );
}
