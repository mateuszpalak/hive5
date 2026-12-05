import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from './cn';
import { uiMessages } from './messages';
import { Button } from './Button';
import { usePresence } from './motion';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** a brand moment above the header (the "What's new" bee, D77): full width, under the panel's top corners */
  media?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** don't close on overlay click / Esc */
  persistent?: boolean;
}

const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

/**
 * Modal dialog (a sheet from the bottom edge on phones). Esc / overlay closes; focus is trapped
 * inside. Closing gives focus back at once; the panel stays mounted (inert) while it animates out.
 */
export function Dialog({ open, onClose, title, description, children, footer, media, size = 'md', persistent }: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  // Callers pass inline `onClose` callbacks, so they change on every render. The focus effect
  // below must run only when the dialog opens: re-running it on each keystroke moved focus out
  // of the field being typed in (PLQ-497). The handlers read the latest values from this ref.
  const latest = useRef({ onClose, persistent, open });
  useLayoutEffect(() => {
    latest.current = { onClose, persistent, open };
  });
  const presence = usePresence(open);
  // the element to give focus back to: read while rendering the open dialog, before a field in it
  // takes focus with `autoFocus` (an effect would already see that field)
  const opener = useRef<HTMLElement | null>(null);
  if (!open) opener.current = null;
  else if (!opener.current) opener.current = document.activeElement as HTMLElement | null;

  useEffect(() => {
    if (!open) return;
    const panelEl = panel.current;
    const previous = opener.current;
    const focusables = () => [...(panel.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex="-1"])') ?? [])];
    // keep a field the content focused itself (`autoFocus`), else `data-autofocus`, else the first control
    if (!panel.current?.contains(document.activeElement)) {
      (focusables().find((el) => el.dataset['autofocus'] !== undefined) ?? focusables()[0] ?? panel.current)?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      // a dialog opened from inside this one (a confirmation, a profile) handles the keys first
      const modals = document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-state="closed"])');
      if (panelEl && modals.length > 1 && modals[modals.length - 1] !== panelEl) return;
      if (e.key === 'Escape' && !latest.current.persistent) {
        e.stopPropagation();
        latest.current.onClose();
      }
      if (e.key === 'Tab') {
        const els = focusables();
        if (els.length === 0) return;
        const first = els[0]!;
        const last = els.at(-1)!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      // only when the dialog really closed or went away (StrictMode re-runs the effect while it is
      // still open); a closed dialog may still be animating out, so `open` decides, not the DOM
      if (!latest.current.open || !panelEl?.isConnected) previous?.focus?.();
    };
  }, [open]);

  if (!presence.mounted) return null;
  return createPortal(
    <div ref={presence.ref} className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div data-state={presence.state} className="absolute inset-0 motion-fade bg-overlay backdrop-blur-[3px]" onClick={persistent || !open ? undefined : onClose} aria-hidden />
      <div
        ref={panel}
        data-state={presence.state}
        inert={!open}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn('relative flex max-h-[92dvh] w-full motion-sheet flex-col rounded-t-2xl border border-border bg-surface shadow-pop sm:rounded-2xl sm:motion-pop', widths[size])}
      >
        {media && <div className="shrink-0 overflow-hidden rounded-t-2xl">{media}</div>}
        <header className="flex items-start gap-3 px-5 pt-5 pb-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base leading-snug font-semibold">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-1 text-sm text-muted">
                {description}
              </p>
            )}
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={uiMessages.t('close')}>
            <X className="size-4" />
          </Button>
        </header>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 scrollbar-thin">{children}</div>}
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** Confirmation dialog helper. */
export function ConfirmDialog(props: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
}) {
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={props.title}
      description={props.description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            {uiMessages.t('cancel')}
          </Button>
          <Button variant={props.danger ? 'danger' : 'primary'} loading={props.loading ?? false} onClick={props.onConfirm} data-autofocus>
            {props.confirmLabel ?? uiMessages.t('confirm')}
          </Button>
        </>
      }
    />
  );
}
