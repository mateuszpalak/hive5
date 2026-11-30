import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Label to the right of a collapsed sidebar control on hover / keyboard focus. Rendered in a portal
 * (the sidebar scrolls, so an absolutely placed tip would be clipped). The control keeps its own
 * aria-label. `tip={null}` renders the control alone (the expanded sidebar shows its label).
 */
export function NavTip({ tip, children }: { tip: ReactNode; children: ReactElement }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  if (tip === null) return children;
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt({ top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hide = () => setAt(null);
  return (
    <span ref={ref} className="relative flex" onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide} onClick={hide}>
      {children}
      {at &&
        createPortal(
          <span
            role="presentation"
            style={{ top: at.top, left: at.left }}
            className="pointer-events-none fixed z-[60] max-w-72 -translate-y-1/2 animate-fade-in rounded-md border border-border bg-surface px-2 py-1 text-xs font-medium whitespace-pre-line text-fg shadow-pop"
          >
            {tip}
          </span>,
          document.body,
        )}
    </span>
  );
}
