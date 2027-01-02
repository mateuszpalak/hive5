import { useEffect, useId, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Bell } from 'lucide-react';
import { inboxReadAllResponseSchema, inboxResponseSchema, PREVIEW_FEATURE_IDS, type InboxItem } from '@hive/contracts';
import { api, defineMessages, TopBarButton, useFeature, useSession, useWsEvent, type ShellTopBarSlotProps } from '@/shell';
import { Button, CountBadge, cn, Spinner, usePresence } from '@/ui';
import { invalidateInbox, useInboxCount } from './inbox-count';
import { relativeTime, stateRef } from './inbox-logic';

export const BELL_PAGE_SIZE = 20;

export const bellMessages = defineMessages(
  'dashboard.bell',
  {
    label: 'Notifications',
    labelCount: { one: 'Notifications: {count} unread or waiting for a decision', other: 'Notifications: {count} unread or waiting for a decision' },
    title: 'Notifications',
    markAllRead: 'Mark all as read',
    empty: 'Nothing new. Everything is handled.',
    more: 'Load more',
    openInbox: 'Open Inbox',
    needsAction: 'Waiting for you',
    failed: 'Could not load notifications',
  },
  {
    label: 'Powiadomienia',
    labelCount: {
      one: 'Powiadomienia: {count} nieprzeczytane lub czekające na decyzję',
      few: 'Powiadomienia: {count} nieprzeczytane lub czekające na decyzję',
      many: 'Powiadomienia: {count} nieprzeczytanych lub czekających na decyzję',
      other: 'Powiadomienia: {count} nieprzeczytanego lub czekającego na decyzję',
    },
    title: 'Powiadomienia',
    markAllRead: 'Oznacz wszystko jako przeczytane',
    empty: 'Nic nowego. Wszystko załatwione.',
    more: 'Załaduj więcej',
    openInbox: 'Otwórz Inbox',
    needsAction: 'Czeka na Ciebie',
    failed: 'Nie udało się wczytać powiadomień',
  },
);

const { t } = bellMessages;

export function InboxBell({ variant }: ShellTopBarSlotProps) {
  const on = useFeature(PREVIEW_FEATURE_IDS.inbox);
  if (!on) return null;
  return <BellButton variant={variant} />;
}

const PANEL_PLACE: Readonly<Record<ShellTopBarSlotProps['variant'], string>> = {
  bar: 'absolute top-full right-0 mt-1 w-96',
  menu: 'fixed bottom-12 left-2 w-96',
  mobile: 'fixed inset-x-2 top-14',
};

function BellButton({ variant }: ShellTopBarSlotProps) {
  const { project } = useSession();
  const [open, setOpen] = useState(false);
  const count = useInboxCount(project?.id ?? null, true);
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const presence = usePresence<HTMLDivElement>(open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = count > 0 ? t('labelCount', { count }) : t('label');
  const icon = (
    <span className="relative grid place-items-center">
      <Bell className={variant === 'mobile' ? 'size-5' : 'size-4'} />
      {count > 0 && <CountBadge count={count} className="absolute -top-1.5 -right-2 h-4 min-w-4 px-1 text-2xs" />}
    </span>
  );
  const toggle = () => setOpen((o) => !o);

  return (
    <div ref={root} className="relative">
      {variant !== 'mobile' ? (
        <TopBarButton aria-label={label} title={label} aria-expanded={open} aria-controls={panelId} active={open} onClick={toggle}>
          {icon}
        </TopBarButton>
      ) : (
        <Button variant="ghost" size="icon" aria-label={label} aria-expanded={open} aria-controls={panelId} onClick={toggle}>
          {icon}
        </Button>
      )}
      {presence.mounted && (
        <div
          ref={presence.ref}
          id={panelId}
          role="dialog"
          aria-label={t('title')}
          data-state={presence.state}
          inert={!open}
          className={cn('motion-drop z-50 flex max-h-[min(32rem,calc(100dvh-5rem))] flex-col overflow-hidden rounded-xl border border-border bg-surface text-fg shadow-pop', PANEL_PLACE[variant])}
        >
          {open && <BellPanel onClose={() => setOpen(false)} />}
        </div>
      )}
    </div>
  );
}

function BellPanel({ onClose }: { onClose: () => void }) {
  const { org, project } = useSession();
  const projectId = project?.id ?? null;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['dashboard', org.id, 'inbox', 'bell', projectId ?? ''] as const;
  const list = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get('/api/dashboard/inbox', inboxResponseSchema, { query: { filter: 'all', ...(projectId ? { projectId } : {}), ...(pageParam ? { before: pageParam } : {}), limit: BELL_PAGE_SIZE } }),
    getNextPageParam: (last) => last.nextBefore,
  });
  useWsEvent('inbox.changed', () => void qc.invalidateQueries({ queryKey: key }));
  const markRead = useMutation({
    mutationFn: (item: InboxItem) => api.post('/api/dashboard/inbox/state', { items: [stateRef(item)], read: true }),
    onSettled: () => void invalidateInbox(qc, org.id),
  });
  const readAll = useMutation({
    mutationFn: () => api.post('/api/dashboard/inbox/read-all', { filter: 'all', projectId }, inboxReadAllResponseSchema),
    onSettled: () => void invalidateInbox(qc, org.id),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const open = (item: InboxItem) => {
    if (item.unread) markRead.mutate(item);
    onClose();
    void navigate({ to: item.link });
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-border-faint px-3 py-2">
        <h2 className="flex-1 text-sm font-semibold">{t('title')}</h2>
        <Button size="sm" variant="ghost" disabled={items.every((i) => !i.unread) || readAll.isPending} onClick={() => readAll.mutate()}>
          {t('markAllRead')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.isLoading ? (
          <div className="grid place-items-center py-8">
            <Spinner />
          </div>
        ) : list.isError ? (
          <p className="px-4 py-6 text-center text-sm text-muted">{t('failed')}</p>
        ) : items.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">{t('empty')}</p>
        ) : (
          <ul role="list" className="p-1">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => open(item)}
                  className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-2 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span aria-hidden className={cn('mt-1.5 size-2 shrink-0 rounded-full', item.unread ? 'bg-accent' : 'bg-transparent')} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-sm', item.unread && 'font-semibold')}>{item.title}</span>
                    {item.preview && <span className="line-clamp-2 text-xs text-muted">{item.preview}</span>}
                    <span className="mt-0.5 flex items-center gap-2 text-xs text-subtle">
                      {item.from && <span className="truncate">{item.from.name}</span>}
                      <span className="shrink-0 tabular-nums">{relativeTime(item.at)}</span>
                      {item.needsAction && <span className="shrink-0 font-medium text-waiting-ink">{t('needsAction')}</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border-faint px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => (onClose(), void navigate({ to: '/dashboard', search: { tab: 'inbox' } as never }))}>
          {t('openInbox')}
        </Button>
        {list.hasNextPage && (
          <Button size="sm" variant="outline" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t('more')}
          </Button>
        )}
      </div>
    </>
  );
}
