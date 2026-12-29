import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn, usePresence } from '@/ui';

export function NavTip({ tip, className, children }: { tip: ReactNode; className?: string; children: ReactElement }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [shown, setShown] = useState(false);
  const presence = usePresence<HTMLSpanElement>(shown && tip !== null);
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setAt({ top: r.top + r.height / 2, left: r.right + 8 });
    setShown(true);
  };
  const hide = () => setShown(false);
  return (
    <span ref={ref} className={cn('relative flex', className)} onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide} onClick={hide}>
      {children}
      {presence.mounted &&
        createPortal(
          <span
            ref={presence.ref}
            role="presentation"
            data-state={presence.state}
            style={{ top: at.top, left: at.left }}
            className="pointer-events-none fixed z-[60] max-w-72 -translate-y-1/2 motion-fade rounded-md border border-border bg-surface px-2 py-1 text-xs font-medium whitespace-pre-line text-fg shadow-pop"
          >
            {tip}
          </span>,
          document.body,
        )}
    </span>
  );
}
