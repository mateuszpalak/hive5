import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  AlarmClock,
  ArrowLeft,
  Bot,
  CheckCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  GitBranch,
  Keyboard,
  MailOpen,
  Mail,
  MessageSquare,
  Send,
  ShieldAlert,
  Signpost,
  Hourglass,
} from 'lucide-react';
import { riskFromRef, type InboxFilter, type InboxItem, type InboxResponse } from '@hive/contracts';
import { api, isTypingEvent, ModuleSlot, useSession, useWsEvent } from '@/shell';
import { Badge, Button, CountBadge, Dialog, EmptyState, HoldButton, Input, ListEmpty, Kbd, Markdown, Menu, RiskChips, SectionToolbar, Spinner, Tabs, Textarea, cn, toast } from '@/ui';
import { actionRequest, DECIDED_IN_SLOT, decisionActions, gateDecisionLink, type DecisionAction } from './logic';
import {
  INBOX_SHORTCUTS,
  INBOX_TABS,
  KIND_LABEL,
  SNOOZE_PRESETS,
  agentDecisionsOf,
  customSnoozeTime,
  decisionOf,
  inboxKeyAction,
  inboxLinkParams,
  moveSelection,
  relativeTime,
  snoozeTime,
  stateRef,
  tabLabel,
} from './inbox-logic';
import { invalidateInbox } from './inbox-count';
import type { ConversationResponse } from './types';
import { dashboardMessages } from './messages';

const { t: tr } = dashboardMessages;

/**
 * Inbox (PLAN §15.1 p.9): one list for mentions, threads, decisions, agent activity, reminders
 * and drafts; every item is answered in place in the details panel. j/k move, r replies, e marks
 * as done. Behind the preview feature `inbox`.
 */

const inboxKey = (orgId: string, filter: InboxFilter, projectId: string | null) => ['dashboard', orgId, 'inbox', filter, projectId ?? ''] as const;

type StatePatch = {
  read?: boolean;
  done?: boolean;
  snoozedUntil?: string | null;
};

function useInboxState() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ items, patch }: { items: InboxItem[]; patch: StatePatch }) =>
      api.post('/api/dashboard/inbox/state', {
        items: items.map(stateRef),
        ...patch,
      }),
    onMutate: ({ items, patch }) => {
      // optimistic: read flag updates in place, done / snoozed items leave the list
      const ids = new Set(items.map((i) => i.id));
      qc.setQueriesData<{ pages: InboxResponse[]; pageParams: unknown[] }>({ queryKey: ['dashboard', org.id, 'inbox'] }, (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((p) => ({
                ...p,
                items: p.items.filter((i) => !(ids.has(i.id) && (patch.done || patch.snoozedUntil))).map((i) => (ids.has(i.id) && patch.read !== undefined ? { ...i, unread: !patch.read } : i)),
              })),
            }
          : data,
      );
    },
    onError: (err) =>
      toast.error(tr('saveFailed'), {
        description: (err as Error).message,
      }),
    onSettled: () => void invalidateInbox(qc, org.id),
  });
}

/**
 * The project comes only from the app's context (top bar). "Project" narrows the list to that
 * project's own items and is offered only while a project is chosen there.
 */
/** `lead`: shown above the list in the scrolling area (the onboarding bar, the add-device card) */
export function InboxView({ lead }: { lead?: ReactNode } = {}) {
  const { t } = dashboardMessages.useT();
  const { org, project } = useSession();
  const projectId = project?.id ?? null;
  const qc = useQueryClient();
  // a link (notification, dashboard counter) may open a filter and an item: `?filter=&item=`
  const [linked] = useState(() => (typeof window === 'undefined' ? { filter: null, item: null } : inboxLinkParams(window.location.search)));
  const [filterChoice, setFilter] = useState<InboxFilter>(linked.filter ?? 'all');
  // "Project" without a project in the context falls back to "All" (e.g. after switching to all projects)
  const filter: InboxFilter = filterChoice === 'project' && !projectId ? 'all' : filterChoice;
  const [selectedId, setSelectedId] = useState<string | null>(linked.item);
  const [detailOpen, setDetailOpen] = useState(linked.item !== null);
  const [shortcuts, setShortcuts] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const setState = useInboxState();

  const query = useInfiniteQuery({
    queryKey: inboxKey(org.id, filter, projectId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get<InboxResponse>('/api/dashboard/inbox', {
        query: { filter, projectId, before: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextBefore,
    refetchInterval: 120_000,
  });
  useWsEvent('inbox.changed', () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox'] }));

  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const first = query.data?.pages[0];
  const counts = first?.counts ?? {};
  const selected = items.find((i) => i.id === selectedId) ?? null;

  // keep a selection on wide screens; drop it when the item left the list
  useEffect(() => {
    // not before the list is loaded: a linked item (`?item=`) would be dropped
    if (!query.data) return;
    if (selectedId && !items.some((i) => i.id === selectedId)) setSelectedId(items[0]?.id ?? null);
    else if (!selectedId && items.length && window.matchMedia?.('(min-width: 1024px)').matches) setSelectedId(items[0]!.id);
  }, [items, selectedId, query.data]);

  const select = useCallback(
    (id: string | null, open = true) => {
      setSelectedId(id);
      if (open) setDetailOpen(true);
      const it = items.find((i) => i.id === id);
      if (it?.unread) setState.mutate({ items: [it], patch: { read: true } });
      if (id) listRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: 'nearest' });
    },
    [items, setState],
  );

  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === '?' && !isTypingEvent(e)) {
        setShortcuts(true);
        return;
      }
      const action = inboxKeyAction(e);
      if (!action) return;
      const ids = items.map((i) => i.id);
      switch (action) {
        case 'next':
        case 'prev':
          e.preventDefault();
          select(moveSelection(ids, selectedId, action === 'next' ? 1 : -1), false);
          return;
        case 'done':
          if (selected) setState.mutate({ items: [selected], patch: { done: true } });
          return;
        case 'toggleRead':
          if (selected)
            setState.mutate({
              items: [selected],
              patch: { read: selected.unread },
            });
          return;
        case 'reply':
          if (selected && replyRef.current) {
            e.preventDefault();
            setDetailOpen(true);
            replyRef.current.focus();
          }
          return;
        case 'open':
          if (selected) router.history.push(selected.link);
          return;
        case 'close':
          setDetailOpen(false);
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selected, selectedId, select, setState, router]);

  const readAll = useMutation({
    mutationFn: () =>
      api.post<{ marked: number }>('/api/dashboard/inbox/read-all', {
        filter,
        projectId,
      }),
    onSuccess: (r) => {
      toast.success(r.marked ? t('inbox.markedRead', { count: r.marked }) : t('inbox.allRead'));
      void invalidateInbox(qc, org.id);
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });

  return (
    <>
      <SectionToolbar
        filters={
          <Tabs
            variant="pill"
            // from sm the pills wrap; on a phone the toolbar's filter row scrolls them on one line
            className="max-w-full min-w-0 flex-wrap gap-y-1.5 max-sm:overflow-visible"
            value={filter}
            onChange={(f) => {
              setFilter(f);
              setSelectedId(null);
              setDetailOpen(false);
            }}
            items={INBOX_TABS.filter((f) => f !== 'project' || projectId !== null).map((f) => ({
              id: f,
              label: tabLabel(f),
              badge: counts[f] ? <CountBadge count={counts[f]} tone="quiet" /> : undefined,
            }))}
          />
        }
        actions={
          <>
            {/* an icon on a phone (the label stays its name), so the filter pills keep the line */}
            <Button variant="ghost" icon={<CheckCheck className="size-4" />} loading={readAll.isPending} onClick={() => readAll.mutate()} title={t('inbox.markAllRead')}>
              <span className="max-sm:sr-only">{t('inbox.markAllRead')}</span>
            </Button>
            <Button size="icon" variant="ghost" aria-label={t('inbox.shortcuts')} onClick={() => setShortcuts(true)}>
              <Keyboard className="size-4" />
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 p-4 sm:p-6">
          {lead}

          {query.isLoading ? (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          ) : query.error ? (
            <EmptyState icon={<ShieldAlert />} title={t('inbox.loadFailed')} description={(query.error as Error).message} action={<Button onClick={() => void query.refetch()}>{t('retry')}</Button>} />
          ) : (
            <div className="grid min-h-[60vh] gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              {/* a grouped list (D69): one faint well, hairlines between rows; a listbox for j / k selection */}
              <section aria-label={t('inbox.list')} className={cn('min-w-0 self-start overflow-hidden rounded-xl bg-fill', detailOpen && selected ? 'hidden lg:block' : '')}>
                {items.length === 0 ? (
                  <ListEmpty icon={<CheckCheck />}>{t('inbox.emptyTitle')}</ListEmpty>
                ) : (
                  <ul ref={listRef} role="listbox" aria-label={t('inbox.items')} className="divide-y divide-border-faint">
                    {items.map((it) => (
                      <InboxRow key={it.id} item={it} selected={it.id === selectedId} onSelect={() => select(it.id)} />
                    ))}
                  </ul>
                )}
                {query.hasNextPage && (
                  <div className="border-t border-border-faint p-2 text-center">
                    <Button size="sm" variant="ghost" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                      {t('inbox.older')}
                    </Button>
                  </div>
                )}
                {first && first.unavailable.length > 0 && <p className="px-4 py-2 text-xs text-muted">{t('inbox.unavailable', { list: first.unavailable.join(', ') })}</p>}
              </section>
              <section aria-label={t('inbox.details')} className={cn('min-w-0 rounded-xl border border-border-faint bg-surface', !(detailOpen && selected) ? 'hidden lg:block' : '')}>
                {selected ? (
                  <InboxDetail key={selected.id} item={selected} replyRef={replyRef} onBack={() => setDetailOpen(false)} onState={(patch) => setState.mutate({ items: [selected], patch })} />
                ) : (
                  <EmptyState icon={<MailOpen />} title={t('inbox.pick')} description={t('inbox.pickHint')} />
                )}
              </section>
            </div>
          )}
          {shortcuts && (
            <Dialog open onClose={() => setShortcuts(false)} title={t('inbox.shortcutsTitle')}>
              <ul className="space-y-2 text-sm">
                {INBOX_SHORTCUTS.map((s) => (
                  <li key={s.keys} className="flex items-center justify-between gap-4">
                    <span>{s.label}</span>
                    <Kbd>{s.keys}</Kbd>
                  </li>
                ))}
              </ul>
            </Dialog>
          )}
        </div>
      </div>
    </>
  );
}

const KIND_ICON: Record<InboxItem['kind'], React.ReactNode> = {
  mention: <MessageSquare />,
  dm: <Mail />,
  thread_reply: <GitBranch />,
  decision: <ShieldAlert />,
  agent_activity: <Bot />,
  agent_decision: <Signpost />,
  reminder: <AlarmClock />,
  draft: <FileText />,
};

function InboxRow({ item, selected, onSelect }: { item: InboxItem; selected: boolean; onSelect: () => void }) {
  const { t } = dashboardMessages.useT();
  return (
    <li role="option" aria-selected={selected} data-item-id={item.id}>
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors duration-(--motion-exit) hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset motion-reduce:transition-none',
          selected && 'bg-selected hover:bg-selected',
        )}
      >
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg bg-surface [&>svg]:size-4', item.needsAction ? 'text-warning' : 'text-muted')}>{KIND_ICON[item.kind]}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            {item.unread && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label={t('inbox.unread')} />}
            <span className={cn('truncate text-sm', item.unread ? 'font-semibold' : 'font-medium')}>{item.title}</span>
          </span>
          {item.preview && <span className="mt-0.5 block truncate text-xs text-muted">{item.preview}</span>}
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <Badge tone={item.needsAction ? 'warning' : 'neutral'}>
              {item.kind === 'agent_decision' && <Signpost aria-hidden />}
              {item.needsAction ? t('inbox.needsDecision') : KIND_LABEL[item.kind]}
            </Badge>
            {/* PLQ-617 (D67 e1): a "Wait for me" run: a neutral chip, not "needs a decision" */}
            {item.ref?.['waiting'] === '1' && (
              <Badge tone="neutral" data-testid="inbox-waiting">
                <Hourglass aria-hidden />
                {t('inbox.waitingForYou')}
              </Badge>
            )}
            {item.from && <span className="truncate">{item.from.name}</span>}
            <span>· {relativeTime(item.at)}</span>
          </span>
        </span>
      </button>
    </li>
  );
}

export function SnoozeMenu({ onSnooze, label }: { onSnooze: (iso: string) => void; label?: string }) {
  const { t } = dashboardMessages.useT();
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState('');
  return (
    <>
      <Menu
        align="end"
        trigger={(p) => (
          <Button {...p} size="sm" variant="ghost" icon={<Clock className="size-4" />}>
            {label ?? t('snooze.label')}
          </Button>
        )}
        items={[
          ...SNOOZE_PRESETS.map((s) => ({
            label: s.label,
            onSelect: () => onSnooze(snoozeTime(s.id)),
          })),
          { type: 'separator' as const },
          { label: t('snooze.custom'), onSelect: () => setCustom(true) },
        ]}
      />
      {custom && (
        <Dialog
          open
          onClose={() => setCustom(false)}
          title={t('snooze.until')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCustom(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={!customSnoozeTime(value)}
                onClick={() => {
                  const iso = customSnoozeTime(value);
                  if (iso) onSnooze(iso);
                  setCustom(false);
                }}
              >
                {t('snooze.label')}
              </Button>
            </>
          }
        >
          <Input type="datetime-local" aria-label={t('snooze.dateTime')} value={value} onChange={(e) => setValue(e.target.value)} />
          {value && !customSnoozeTime(value) && <p className="mt-2 text-xs text-danger">{t('snooze.future')}</p>}
        </Dialog>
      )}
    </>
  );
}

export function InboxDetail({
  item,
  replyRef,
  onBack,
  onState,
}: {
  item: InboxItem;
  replyRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  onBack: () => void;
  onState: (patch: StatePatch) => void;
}) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const qc = useQueryClient();
  const { org } = useSession();
  const decision = decisionOf(item);
  const agentDecisions = agentDecisionsOf(item);
  const reminderId = item.kind === 'reminder' ? item.ref?.['reminderId'] : undefined;

  const act = useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = decision ? actionRequest(decision, action) : null;
      if (!req) throw new Error(t('inbox.notFromInbox'));
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      toast.success(action === 'reject' || action === 'decline' ? t('rejected') : t('decisionSaved'));
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });

  const reminder = useMutation({
    mutationFn: (a: { kind: 'snooze'; remindAt: string } | { kind: 'done' }) =>
      a.kind === 'snooze'
        ? api.post(`/api/dashboard/inbox/reminders/${reminderId}/snooze`, {
            remindAt: a.remindAt,
          })
        : api.post(`/api/dashboard/inbox/reminders/${reminderId}/done`),
    onSuccess: (_r, a) => {
      toast.success(a.kind === 'done' ? t('reminders.done') : t('reminders.snoozed'));
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-col gap-2 border-b border-border p-4">
        <div className="flex items-start gap-2">
          <Button size="icon-sm" variant="ghost" aria-label={t('inbox.back')} className="lg:hidden" onClick={onBack}>
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <Badge tone={item.needsAction ? 'warning' : 'neutral'}>
                {item.kind === 'agent_decision' && <Signpost aria-hidden />}
                {KIND_LABEL[item.kind]}
              </Badge>
              {item.from && <span>{item.from.name}</span>}
              <span className="whitespace-nowrap">· {relativeTime(item.at)}</span>
            </p>
            <h2 className="mt-1 text-base font-semibold break-words">{item.title}</h2>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {reminderId ? (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<CheckCircle2 className="size-4" />}
                loading={reminder.isPending && reminder.variables?.kind === 'done'}
                onClick={() => reminder.mutate({ kind: 'done' })}
              >
                {t('done')}
              </Button>
              <SnoozeMenu label={t('inbox.remindLater')} onSnooze={(remindAt) => reminder.mutate({ kind: 'snooze', remindAt })} />
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-4" />} onClick={() => onState({ done: true })}>
                {t('inbox.handled')}
              </Button>
              <SnoozeMenu onSnooze={(snoozedUntil) => onState({ snoozedUntil })} />
            </>
          )}
          <Button size="sm" variant="ghost" icon={item.unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />} onClick={() => onState({ read: item.unread })}>
            {item.unread ? t('inbox.markRead') : t('inbox.markUnread')}
          </Button>
          <Button size="sm" variant="outline" icon={<ExternalLink className="size-4" />} onClick={() => router.history.push(item.link)}>
            {t('open')}
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {item.reply.kind === 'message' ? (
          <Conversation item={item} channelId={item.reply.channelId} threadId={item.reply.threadId} replyRef={replyRef} />
        ) : (
          <div className="space-y-4 p-4 text-sm">
            {/* PLQ-561 (D57): the agents module lists the flow's decisions: keep or change each one */}
            {agentDecisions && <ModuleSlot name="dashboard.decision" props={{ decision: agentDecisions, onDecided: () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id] }) }} />}
            {agentDecisions || (decision && DECIDED_IN_SLOT.has(decision.kind)) ? null : item.preview ? (
              <p className="whitespace-pre-wrap break-words">{item.preview}</p>
            ) : (
              <p className="text-muted">{t('inbox.noDetails')}</p>
            )}
            {decision && decision.kind === 'tool_approval' && <RiskChips risk={riskFromRef(decision.ref)} />}
            {/* modules add the content of their decisions here (e.g. the diff of agent instructions) */}
            {decision && <ModuleSlot name="dashboard.decision" props={{ decision, onDecided: () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id] }) }} />}
            {decision && (
              <div className="flex flex-wrap gap-2">
                {decisionActions(decision).map((a) =>
                  a.id === 'approve' && decision.kind === 'tool_approval' && riskFromRef(decision.ref)?.level === 'high' ? (
                    <HoldButton
                      key={a.id}
                      size="md"
                      loading={act.isPending && act.variables === a.id}
                      disabled={act.isPending}
                      hint={t('decisions.holdHint')}
                      confirmLabel={t('decisions.holdConfirm')}
                      onConfirm={() => act.mutate(a.id)}
                    >
                      {t('decisions.hold')}
                    </HoldButton>
                  ) : (
                    <Button
                      key={a.id}
                      variant={a.tone === 'primary' ? 'primary' : 'outline'}
                      loading={act.isPending && act.variables === a.id}
                      disabled={act.isPending}
                      onClick={() => act.mutate(a.id)}
                    >
                      {a.label}
                    </Button>
                  ),
                )}
                {gateDecisionLink(decision) ? (
                  <Button variant="primary" icon={<ShieldAlert className="size-4" />} onClick={() => router.history.push(gateDecisionLink(decision)!)}>
                    {t('openAndDecide')}
                  </Button>
                ) : (
                  decisionActions(decision).length === 0 && !DECIDED_IN_SLOT.has(decision.kind) && <p className="text-muted">{t('inbox.decideAtSource')}</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Conversation({ item, channelId, threadId, replyRef }: { item: InboxItem; channelId: string; threadId: string | null; replyRef: React.MutableRefObject<HTMLTextAreaElement | null> }) {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const key = ['dashboard', org.id, 'inbox-conversation', channelId, threadId ?? ''] as const;
  const conv = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<ConversationResponse>('/api/dashboard/inbox/conversation', {
        query: { channelId, threadId },
      }),
  });
  useWsEvent('chat.message.created', (p) => {
    const m = (p as { message?: { channelId?: string } }).message;
    if (m?.channelId === channelId) void qc.invalidateQueries({ queryKey: key });
  });
  const endRef = useRef<HTMLDivElement | null>(null);
  // Block body on purpose: Chromium's scrollIntoView returns a Promise, and an effect must never
  // return anything but a cleanup function (React would call the Promise as `destroy`).
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [conv.data?.messages.length]);

  if (conv.isLoading)
    return (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    );
  if (conv.error) return <p className="p-4 text-sm text-danger">{(conv.error as Error).message}</p>;
  const data = conv.data!;
  return (
    <div className="flex h-full flex-col">
      <ol className="flex-1 space-y-3 p-4" aria-label={t('inbox.conversation')}>
        {data.messages.map((m) => (
          <li key={m.id} className={cn('text-sm', m.id === item.messageId && 'rounded-lg bg-accent/5 p-2 ring-1 ring-accent/30')}>
            <p className="text-xs text-muted">
              <span className="font-medium text-fg">{m.author.name}</span> · {relativeTime(m.createdAt)}
            </p>
            <Markdown className="break-words">{m.body}</Markdown>
          </li>
        ))}
        <div ref={endRef} />
      </ol>
      {data.canWrite ? (
        <ReplyComposer
          key={`${channelId}:${threadId ?? ''}`}
          channelId={channelId}
          threadId={threadId}
          initial={data.draft}
          replyRef={replyRef}
          onSent={() => void qc.invalidateQueries({ queryKey: key })}
        />
      ) : (
        <p className="border-t border-border p-3 text-xs text-muted">{t('inbox.cannotWrite')}</p>
      )}
    </div>
  );
}

const DRAFT_DEBOUNCE_MS = 800;

export function ReplyComposer({
  channelId,
  threadId,
  initial,
  replyRef,
  onSent,
}: {
  channelId: string;
  threadId: string | null;
  initial: string;
  replyRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  onSent: () => void;
}) {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const [body, setBody] = useState(initial);
  const saved = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveDraft = useCallback(
    (text: string) => {
      if (text === saved.current) return;
      saved.current = text;
      void api
        .put('/api/dashboard/inbox/drafts', { channelId, threadId, body: text })
        .then(() =>
          qc.invalidateQueries({
            queryKey: ['dashboard', org.id, 'inbox', 'drafts'],
          }),
        )
        .catch(() => {
          saved.current = '';
        });
    },
    [channelId, threadId, qc, org.id],
  );
  // flush the draft when leaving the conversation
  const latest = useRef(body);
  latest.current = body;
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      saveDraft(latest.current);
    },
    [saveDraft],
  );

  const send = useMutation({
    mutationFn: (text: string) =>
      api.post(`/api/chat/channels/${channelId}/messages`, {
        body: text,
        ...(threadId ? { threadId } : {}),
      }),
    onSuccess: () => {
      if (timer.current) clearTimeout(timer.current);
      setBody('');
      saveDraft('');
      toast.success(t('inbox.replySent'));
      onSent();
      void invalidateInbox(qc, org.id);
    },
    onError: (err) =>
      toast.error(t('inbox.sendFailed'), {
        description: (err as Error).message,
      }),
  });

  const submit = () => {
    const text = body.trim();
    if (text && !send.isPending) send.mutate(text);
  };

  return (
    <form
      className="border-t border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2">
        <Textarea
          ref={replyRef}
          aria-label={threadId ? t('inbox.replyThread') : t('inbox.writeMessage')}
          placeholder={threadId ? t('inbox.replyThreadPlaceholder') : t('inbox.writeMessagePlaceholder')}
          rows={2}
          className="min-h-[2.5rem] flex-1 resize-y"
          value={body}
          onChange={(e) => {
            const text = e.target.value;
            setBody(text);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => saveDraft(text), DRAFT_DEBOUNCE_MS);
          }}
          onKeyDown={(e) => {
            // same as the chat composer: Enter sends, Shift+Enter adds a new line
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
        />
        <Button type="submit" variant="primary" size="icon" aria-label={t('inbox.send')} loading={send.isPending} disabled={!body.trim()}>
          <Send className="size-4" />
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">{t('inbox.enterHint')}</p>
    </form>
  );
}
