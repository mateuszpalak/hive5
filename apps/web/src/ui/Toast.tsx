import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, TriangleAlert, X, XCircle } from 'lucide-react';
import { cn } from './cn';
import { uiMessages } from './messages';
import { usePresence } from './motion';

export type ToastTone = 'info' | 'success' | 'error' | 'warning';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  title: ReactNode;
  description?: ReactNode;
  action?: { label: string; onClick: () => void };
  duration: number;
  /** dismissed, animating out (the Toaster removes it when the exit ends) */
  leaving?: boolean;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function push(tone: ToastTone, title: ReactNode, opts: { description?: ReactNode; action?: ToastItem['action']; duration?: number } = {}): number {
  const id = nextId++;
  const item: ToastItem = { id, tone, title, duration: opts.duration ?? (tone === 'error' ? 7000 : 4000), ...opts };
  items = [...items.slice(-4), item];
  emit();
  if (item.duration > 0) setTimeout(() => dismiss(id), item.duration);
  return id;
}

export function dismiss(id: number): void {
  if (!items.some((t) => t.id === id && !t.leaving)) return;
  items = items.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
}

function remove(id: number): void {
  items = items.filter((t) => t.id !== id);
  emit();
}

/**
 * Global toasts (no hook needed):
 *   toast.success('Saved')
 *   toast.error('Could not save', { description: err.message })
 */
export const toast = Object.assign((title: ReactNode, opts?: Parameters<typeof push>[2]) => push('info', title, opts), {
  info: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('info', title, opts),
  success: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('success', title, opts),
  error: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('error', title, opts),
  warning: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('warning', title, opts),
  dismiss,
});

const icons = { info: Info, success: CheckCircle2, error: XCircle, warning: TriangleAlert };
const iconColor = { info: 'text-info', success: 'text-success', error: 'text-danger', warning: 'text-warning' };

/** Mount once (the app shell does). */
export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
    () => items,
  );
  // Screen readers: two live regions that exist from the first render (so additions are announced
  // reliably) carry the newest toast's text: errors interrupt (role=alert), the rest wait (status).
  const latestError = list.findLast((t) => t.tone === 'error' && !t.leaving);
  const latestPolite = list.findLast((t) => t.tone !== 'error' && !t.leaving);
  return createPortal(
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {latestPolite && <Announcement key={latestPolite.id} item={latestPolite} />}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {latestError && <Announcement key={latestError.id} item={latestError} />}
      </div>
      <section
        aria-label={uiMessages.t('notifications')}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center px-4 pt-2 pb-4 sm:inset-x-auto sm:right-0 sm:items-end"
      >
        {list.map((t) => (
          <ToastCard key={t.id} item={t} />
        ))}
      </section>
    </>,
    document.body,
  );
}

/**
 * One toast: rises in; dismissed, it fades out and its row folds away (grid rows) so the ones
 * above slide down instead of jumping.
 */
function ToastCard({ item: t }: { item: ToastItem }) {
  const presence = usePresence(!t.leaving);
  useLayoutEffect(() => {
    if (!presence.mounted) remove(t.id);
  }, [presence.mounted, t.id]);
  const Icon = icons[t.tone];
  return (
    <div ref={presence.ref} data-state={presence.state} inert={t.leaving} className="motion-collapse w-full max-w-sm">
      <div className={cn(t.leaving && 'overflow-hidden')}>
        {/* the gap lives inside the fold, so it folds away too */}
        <div className="pt-2">
          <div data-state={presence.state} className="pointer-events-auto flex motion-pop items-start gap-3 rounded-xl border border-border bg-surface p-3 shadow-pop">
            <Icon aria-hidden className={cn('mt-0.5 size-5 shrink-0', iconColor[t.tone])} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.title}</p>
              {t.description && <p className="mt-0.5 text-sm break-words text-muted">{t.description}</p>}
              {t.action && (
                <button
                  type="button"
                  className="mt-1.5 text-sm font-medium text-link"
                  onClick={() => {
                    t.action!.onClick();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button type="button" aria-label={uiMessages.t('close')} onClick={() => dismiss(t.id)} className="text-subtle hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Announcement({ item }: { item: ToastItem }) {
  return (
    <span>
      {item.title}
      {item.description ? <>. {item.description}</> : null}
    </span>
  );
}
