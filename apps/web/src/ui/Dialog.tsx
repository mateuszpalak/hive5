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
  closeButton?: boolean;
  size?: 'sm' | 'md' | 'form' | 'lg' | 'xl';
  persistent?: boolean;
}

const OPEN_MENU = '[role="menu"]:not([data-state="closed"])';

const widths = { sm: 'sm:max-w-[360px]', md: 'sm:max-w-[440px]', form: 'sm:max-w-[540px]', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' };

type DialogContent = Pick<DialogProps, 'title' | 'description' | 'children' | 'footer'>;

function useContentUntilClosed(open: boolean, content: DialogContent): DialogContent {
  const lastOpen = useRef(content);
  if (open) lastOpen.current = content;
  return lastOpen.current;
}

export function Dialog({ open, onClose, closeButton = true, size = 'md', persistent, ...content }: DialogProps) {
  const { title, description, children, footer } = useContentUntilClosed(open, content);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const latest = useRef({ onClose, persistent, open });
  useLayoutEffect(() => {
    latest.current = { onClose, persistent, open };
  });
  const presence = usePresence(open);
  const opener = useRef<HTMLElement | null>(null);
  if (!open) opener.current = null;
  else if (!opener.current) opener.current = document.activeElement as HTMLElement | null;

  useEffect(() => {
    if (!open) return;
    const panelEl = panel.current;
    const previous = opener.current;
    const focusables = () => [...(panel.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex="-1"])') ?? [])];
    if (!panel.current?.contains(document.activeElement)) {
      (focusables().find((el) => el.dataset['autofocus'] !== undefined) ?? focusables()[0] ?? panel.current)?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      const modals = document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-state="closed"])');
      if (panelEl && modals.length > 1 && modals[modals.length - 1] !== panelEl) return;
      if (e.key === 'Escape' && document.querySelector(OPEN_MENU)) return;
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
      if (!latest.current.open || !panelEl?.isConnected) previous?.focus?.();
    };
  }, [open]);

  if (!presence.mounted) return null;
  return createPortal(
    <div ref={presence.ref} className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div data-state={presence.state} className="absolute inset-0 motion-fade bg-scrim" onClick={persistent || !open ? undefined : onClose} aria-hidden />
      <div
        ref={panel}
        data-state={presence.state}
        inert={!open}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          'relative flex max-h-[92dvh] w-full motion-sheet flex-col rounded-t-2xl border border-b-0 border-line-strong bg-bg pb-[env(safe-area-inset-bottom)] shadow-dialog outline-none sm:rounded-2xl sm:border-b sm:pb-0 sm:motion-pop',
          widths[size],
        )}
      >
        <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong sm:hidden" />
        <header className={cn('flex items-start gap-2.5 px-5 pt-3 sm:pt-[18px]', !children && 'pb-4')}>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-0.5 text-sm text-muted">
                {description}
              </p>
            )}
          </div>
          {closeButton && (
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={uiMessages.t('close')} className="-mr-1">
              <X className="size-4" />
            </Button>
          )}
        </header>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">{children}</div>}
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 rounded-b-[inherit] border-t border-line bg-panel px-5 py-3">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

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
      closeButton={false}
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
