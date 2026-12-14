import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, Info, TriangleAlert, X } from 'lucide-react';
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

export const toast = Object.assign((title: ReactNode, opts?: Parameters<typeof push>[2]) => push('info', title, opts), {
  info: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('info', title, opts),
  success: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('success', title, opts),
  error: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('error', title, opts),
  warning: (title: ReactNode, opts?: Parameters<typeof push>[2]) => push('warning', title, opts),
  dismiss,
});

const icons = { info: Info, success: Check, error: CircleAlert, warning: TriangleAlert };
const iconColor = { info: 'text-muted', success: 'text-done', error: 'text-danger', warning: 'text-muted' };

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
    () => items,
  );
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

function ToastCard({ item: t }: { item: ToastItem }) {
  const presence = usePresence(!t.leaving);
  useLayoutEffect(() => {
    if (!presence.mounted) remove(t.id);
  }, [presence.mounted, t.id]);
  const Icon = icons[t.tone];
  return (
    <div ref={presence.ref} data-state={presence.state} inert={t.leaving} className="motion-collapse w-full max-w-sm">
      <div className={cn(t.leaving && 'overflow-hidden')}>
        <div className="pt-2">
          <div
            data-state={presence.state}
            data-toast={t.tone}
            className="pointer-events-auto flex motion-pop items-start gap-2.5 rounded-lg border border-line-strong bg-island py-2 pr-1.5 pl-3 text-sm text-ink shadow-float"
          >
            <Icon aria-hidden strokeWidth={2.4} className={cn('mt-[3px] size-3.5 shrink-0', iconColor[t.tone])} />
            <div className="min-w-0 flex-1 py-px">
              <p className="font-medium [overflow-wrap:anywhere]">{t.title}</p>
              {t.description && <p className="mt-0.5 text-small break-words text-muted">{t.description}</p>}
            </div>
            {t.action && (
              <button
                type="button"
                className="shrink-0 self-center rounded-xs px-1 text-small text-muted underline underline-offset-[3px] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => {
                  t.action!.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label={uiMessages.t('close')}
              onClick={() => dismiss(t.id)}
              className="grid size-6 shrink-0 place-items-center rounded-sm text-subtle hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-3.5" />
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
