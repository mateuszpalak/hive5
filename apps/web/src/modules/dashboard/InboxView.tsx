import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AlarmClock, ArrowLeft, Bot, CheckCheck, CheckCircle2, Clock, ExternalLink, FileText, GitBranch, Keyboard, MailOpen, Mail, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { riskFromRef, type InboxFilter, type InboxItem, type InboxResponse } from '@hive/contracts';
import { api, ModuleSlot, useSession, useWsEvent } from '@/shell';
import { Badge, Button, Dialog, EmptyState, HoldButton, ILLUSTRATIONS, Input, Kbd, Markdown, Menu, RiskChips, Select, Spinner, Tabs, Textarea, cn, toast } from '@/ui';
import { actionRequest, DECIDED_IN_SLOT, decisionActions, gateDecisionLink, type DecisionAction } from './logic';
import { INBOX_SHORTCUTS, INBOX_TABS, KIND_LABEL, SNOOZE_PRESETS, customSnoozeTime, decisionOf, inboxKeyAction, moveSelection, relativeTime, snoozeTime, stateRef, tabLabel } from './inbox-logic';
import type { ConversationResponse } from './types';

/**
 * Skrzynka (PLAN §15.1 p.9): one list for mentions, threads, decisions, agent activity, reminders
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
      toast.error('Nie udało się zapisać', {
        description: (err as Error).message,
      }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox'] }),
  });
}

export function InboxView({ defaultProjectId }: { defaultProjectId: string | null }) {
  const { org, projects } = useSession();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [tabProject, setTabProject] = useState<string | null>(defaultProjectId ?? projects[0]?.id ?? null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const projectId = filter === 'project' ? tabProject : defaultProjectId;
  const setState = useInboxState();

  const query = useInfiniteQuery({
    queryKey: inboxKey(org.id, filter, projectId),
    enabled: filter !== 'project' || !!tabProject,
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
    if (selectedId && !items.some((i) => i.id === selectedId)) setSelectedId(items[0]?.id ?? null);
    else if (!selectedId && items.length && window.matchMedia?.('(min-width: 1024px)').matches) setSelectedId(items[0]!.id);
  }, [items, selectedId]);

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
      if (e.key === '?' && !(e.target as HTMLElement)?.closest?.('input,textarea')) {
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
      toast.success(r.marked ? `Oznaczono jako przeczytane: ${r.marked}` : 'Wszystko było już przeczytane');
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox'] });
    },
    onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }),
  });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs
          variant="pill"
          className="min-w-0 basis-full"
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setSelectedId(null);
            setDetailOpen(false);
          }}
          items={INBOX_TABS.filter((f) => f !== 'project' || projects.length > 0).map((f) => ({
            id: f,
            label: tabLabel(f),
            badge: counts[f] ? <span className="rounded-full bg-accent/15 px-1.5 text-xs text-accent-hover">{counts[f]}</span> : undefined,
          }))}
        />
        {filter === 'project' && (
          <Select aria-label="Projekt skrzynki" className="w-full min-w-0 sm:w-48" value={tabProject ?? ''} onChange={(e) => setTabProject(e.target.value || null)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" icon={<CheckCheck className="size-4" />} loading={readAll.isPending} onClick={() => readAll.mutate()}>
          Oznacz wszystko jako przeczytane
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Skróty klawiszowe" onClick={() => setShortcuts(true)}>
          <Keyboard className="size-4" />
        </Button>
      </div>

      {query.isLoading ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : query.error ? (
        <EmptyState
          icon={<ShieldAlert />}
          title="Nie udało się wczytać skrzynki"
          description={(query.error as Error).message}
          action={<Button onClick={() => void query.refetch()}>Spróbuj ponownie</Button>}
        />
      ) : (
        <div className="grid min-h-[60vh] gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section aria-label="Lista skrzynki" className={cn('min-w-0 rounded-xl border border-border bg-surface', detailOpen && selected ? 'hidden lg:block' : '')}>
            {items.length === 0 ? (
              <EmptyState
                illustration={ILLUSTRATIONS.bee}
                title="Pusto — wszystko załatwione"
                description="Możesz spokojnie wrócić do swojej pracy. Nowe wzmianki, decyzje i przypomnienia pojawią się tutaj."
              />
            ) : (
              <ul ref={listRef} role="listbox" aria-label="Pozycje" className="divide-y divide-border">
                {items.map((it) => (
                  <InboxRow key={it.id} item={it} selected={it.id === selectedId} onSelect={() => select(it.id)} />
                ))}
              </ul>
            )}
            {query.hasNextPage && (
              <div className="p-2 text-center">
                <Button size="sm" variant="ghost" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                  Pokaż starsze
                </Button>
              </div>
            )}
            {first && first.unavailable.length > 0 && <p className="px-4 py-2 text-xs text-muted">Część źródeł jest chwilowo niedostępna ({first.unavailable.join(', ')}).</p>}
          </section>
          <section aria-label="Szczegóły" className={cn('min-w-0 rounded-xl border border-border bg-surface', !(detailOpen && selected) ? 'hidden lg:block' : '')}>
            {selected ? (
              <InboxDetail key={selected.id} item={selected} replyRef={replyRef} onBack={() => setDetailOpen(false)} onState={(patch) => setState.mutate({ items: [selected], patch })} />
            ) : (
              <EmptyState icon={<MailOpen />} title="Wybierz pozycję" description="Klawisze j i k przechodzą między pozycjami, r otwiera odpowiedź." />
            )}
          </section>
        </div>
      )}
      {shortcuts && (
        <Dialog open onClose={() => setShortcuts(false)} title="Skróty w skrzynce">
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
  );
}

const KIND_ICON: Record<InboxItem['kind'], React.ReactNode> = {
  mention: <MessageSquare />,
  dm: <Mail />,
  thread_reply: <GitBranch />,
  decision: <ShieldAlert />,
  agent_activity: <Bot />,
  reminder: <AlarmClock />,
  draft: <FileText />,
};

function InboxRow({ item, selected, onSelect }: { item: InboxItem; selected: boolean; onSelect: () => void }) {
  return (
    <li role="option" aria-selected={selected} data-item-id={item.id}>
      <button
        type="button"
        onClick={onSelect}
        className={cn('flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2', selected && 'bg-surface-2 ring-1 ring-inset ring-accent/40')}
      >
        <span className={cn('mt-0.5 shrink-0 [&>svg]:size-4', item.needsAction ? 'text-warning' : 'text-muted')}>{KIND_ICON[item.kind]}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            {item.unread && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label="Nieprzeczytane" />}
            <span className={cn('truncate text-sm', item.unread ? 'font-semibold' : 'font-medium')}>{item.title}</span>
          </span>
          {item.preview && <span className="mt-0.5 block truncate text-xs text-muted">{item.preview}</span>}
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <Badge tone={item.needsAction ? 'warning' : 'neutral'}>{item.needsAction ? 'Wymaga decyzji' : KIND_LABEL[item.kind]}</Badge>
            {item.from && <span className="truncate">{item.from.name}</span>}
            <span>· {relativeTime(item.at)}</span>
          </span>
        </span>
      </button>
    </li>
  );
}

export function SnoozeMenu({ onSnooze, label = 'Odłóż' }: { onSnooze: (iso: string) => void; label?: string }) {
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState('');
  return (
    <>
      <Menu
        align="end"
        trigger={(p) => (
          <Button {...p} size="sm" variant="ghost" icon={<Clock className="size-4" />}>
            {label}
          </Button>
        )}
        items={[
          ...SNOOZE_PRESETS.map((s) => ({
            label: s.label,
            onSelect: () => onSnooze(snoozeTime(s.id)),
          })),
          { type: 'separator' as const },
          { label: 'Wybierz datę i godzinę…', onSelect: () => setCustom(true) },
        ]}
      />
      {custom && (
        <Dialog
          open
          onClose={() => setCustom(false)}
          title="Odłóż do…"
          footer={
            <>
              <Button variant="ghost" onClick={() => setCustom(false)}>
                Anuluj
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
                Odłóż
              </Button>
            </>
          }
        >
          <Input type="datetime-local" aria-label="Data i godzina" value={value} onChange={(e) => setValue(e.target.value)} />
          {value && !customSnoozeTime(value) && <p className="mt-2 text-xs text-danger">Wybierz termin w przyszłości.</p>}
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
  const router = useRouter();
  const qc = useQueryClient();
  const { org } = useSession();
  const decision = decisionOf(item);
  const reminderId = item.kind === 'reminder' ? item.ref?.['reminderId'] : undefined;

  const act = useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = decision ? actionRequest(decision, action) : null;
      if (!req) throw new Error('Tej decyzji nie można podjąć ze skrzynki');
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      toast.success(action === 'reject' || action === 'decline' ? 'Odrzucono' : 'Zapisano decyzję');
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
    onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }),
  });

  const reminder = useMutation({
    mutationFn: (a: { kind: 'snooze'; remindAt: string } | { kind: 'done' }) =>
      a.kind === 'snooze'
        ? api.post(`/api/dashboard/inbox/reminders/${reminderId}/snooze`, {
            remindAt: a.remindAt,
          })
        : api.post(`/api/dashboard/inbox/reminders/${reminderId}/done`),
    onSuccess: (_r, a) => {
      toast.success(a.kind === 'done' ? 'Przypomnienie załatwione' : 'Przypomnienie odłożone');
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
    },
    onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }),
  });

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-col gap-2 border-b border-border p-4">
        <div className="flex items-start gap-2">
          <Button size="icon-sm" variant="ghost" aria-label="Wróć do listy" className="lg:hidden" onClick={onBack}>
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <Badge tone={item.needsAction ? 'warning' : 'neutral'}>{KIND_LABEL[item.kind]}</Badge>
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
                Gotowe
              </Button>
              <SnoozeMenu label="Przypomnij później" onSnooze={(remindAt) => reminder.mutate({ kind: 'snooze', remindAt })} />
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-4" />} onClick={() => onState({ done: true })}>
                Załatwione
              </Button>
              <SnoozeMenu onSnooze={(snoozedUntil) => onState({ snoozedUntil })} />
            </>
          )}
          <Button size="sm" variant="ghost" icon={item.unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />} onClick={() => onState({ read: item.unread })}>
            {item.unread ? 'Przeczytane' : 'Nieprzeczytane'}
          </Button>
          <Button size="sm" variant="outline" icon={<ExternalLink className="size-4" />} onClick={() => router.history.push(item.link)}>
            Otwórz
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {item.reply.kind === 'message' ? (
          <Conversation item={item} channelId={item.reply.channelId} threadId={item.reply.threadId} replyRef={replyRef} />
        ) : (
          <div className="space-y-4 p-4 text-sm">
            {decision && DECIDED_IN_SLOT.has(decision.kind) ? null : item.preview ? <p className="whitespace-pre-wrap break-words">{item.preview}</p> : <p className="text-muted">Brak szczegółów.</p>}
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
                      hint="Wysokie ryzyko: przytrzymaj, aby zatwierdzić"
                      confirmLabel="Na pewno zatwierdź"
                      onConfirm={() => act.mutate(a.id)}
                    >
                      Przytrzymaj, aby zatwierdzić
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
                    Otwórz i zdecyduj
                  </Button>
                ) : (
                  decisionActions(decision).length === 0 && !DECIDED_IN_SLOT.has(decision.kind) && <p className="text-muted">Tę decyzję podejmiesz w miejscu źródłowym — użyj „Otwórz”.</p>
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
      <ol className="flex-1 space-y-3 p-4" aria-label="Rozmowa">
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
        <p className="border-t border-border p-3 text-xs text-muted">Nie możesz pisać w tej rozmowie.</p>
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
      toast.success('Wysłano odpowiedź');
      onSent();
      void qc.invalidateQueries({ queryKey: ['dashboard', org.id, 'inbox'] });
    },
    onError: (err) =>
      toast.error('Nie udało się wysłać', {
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
          aria-label={threadId ? 'Odpowiedz w wątku' : 'Napisz wiadomość'}
          placeholder={threadId ? 'Odpowiedz w wątku…' : 'Napisz wiadomość…'}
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
        <Button type="submit" variant="primary" size="icon" aria-label="Wyślij" loading={send.isPending} disabled={!body.trim()}>
          <Send className="size-4" />
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">Enter wysyła, Shift+Enter dodaje nową linię.</p>
    </form>
  );
}
