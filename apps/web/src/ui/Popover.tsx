import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { MENU_SURFACE } from './Menu';

const OWN_LAYERS = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]';

export interface PopoverTriggerProps {
  onClick: () => void;
  'aria-haspopup': 'dialog';
  'aria-expanded': boolean;
  'aria-controls': string;
}

export interface PopoverProps {
  trigger: (props: PopoverTriggerProps) => ReactElement;
  children: ReactNode;
  label: string;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  className?: string;
}

export function Popover({ trigger, children, label, side = 'bottom', align = 'start', className }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || root.current?.contains(target) || target.closest(OWN_LAYERS)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(OWN_LAYERS)) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <span ref={root} className="relative inline-flex">
      {trigger({ onClick: () => setOpen((v) => !v), 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': id })}
      <div
        id={id}
        role="group"
        aria-label={label}
        hidden={!open}
        className={cn(
          MENU_SURFACE,
          'absolute z-50 w-max max-w-[min(20rem,calc(100vw-1rem))] p-2',
          side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
          align === 'start' ? 'left-0' : 'right-0',
          className,
        )}
      >
        {children}
      </div>
    </span>
  );
}
