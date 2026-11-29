import { agentsResponseSchema } from '@hive/contracts';
import { useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ArrowUp, Check, ChevronDown, FolderKanban, MessageSquareText, X } from 'lucide-react';
import type { DashboardSettings, Id, Message } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { Avatar, Button, Card, cn, Kbd, Menu, Select, Spinner, Switch, toast } from '@/ui';
import './hive-alive.css';
import { askableAgents, askBody, askLink, askOnMessage, defaultAgent, type AskAgent, type AskProgress } from './ask';

const STATUS_TEXT: Record<AskProgress['status'], string> = {
  sending: 'Wysyłam…',
  sent: 'Wysłano, agent zaraz zacznie',
  working: 'Pracuje…',
  done: 'Odpowiedział',
  failed: 'Nie udało się',
};

/**
 * „Poproś agenta”: one calm composer on top of the dashboard. Sending opens the agent's DM in a new
 * conversation tab (titled by the server from the request's first line) and posts the request there as
 * me, so the run goes on my Claude limit. Then it either goes to that tab or — „Zostań na Pulpicie” —
 * follows the run here.
 */
export function AskAgentWidget({
  settings,
  onSave,
  defaultProjectId,
  inputRef,
}: {
  settings: DashboardSettings;
  onSave: (patch: Partial<DashboardSettings>) => void;
  defaultProjectId: Id | null;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const { org, projects } = useSession();
  const router = useRouter();
  const ids = useId();
  const agentsQ = useQuery({
    queryKey: ['dashboard', org.id, 'ask-agents'],
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
    staleTime: 60_000,
  });
  const agents = useMemo(() => askableAgents(agentsQ.data ?? []), [agentsQ.data]);
  const [projectId, setProjectId] = useState<Id | null>(defaultProjectId);
  const [pickedId, setPickedId] = useState<Id | null>(null);
  const agent = (pickedId ? agents.find((a) => a.id === pickedId) : undefined) ?? defaultAgent(agents, settings.askAgentId?.[org.id], projectId);
  const [text, setText] = useState('');
  const stay = settings.askStay === true;
  const [runs, setRuns] = useState<AskProgress[]>([]);
  const busy = runs.some((r) => r.status === 'sending');
  const local = useRef<HTMLTextAreaElement | null>(null);

  const patchRun = (id: string, patch: Partial<AskProgress> | ((p: AskProgress) => AskProgress)) =>
    setRuns((list) => list.map((r) => (r.id === id ? (typeof patch === 'function' ? patch(r) : { ...r, ...patch }) : r)));

  const onMessage = ({ message }: { message: Message }) => setRuns((list) => (list.length ? list.map((r) => askOnMessage(r, message)) : list));
  useWsEvent('chat.message.created', onMessage, runs.length > 0);
  useWsEvent('chat.message.updated', onMessage, runs.length > 0);
  useWsEvent('chat.agent.activity', ({ messageId, activity }) => setRuns((list) => list.map((r) => (r.replyId === messageId && r.status === 'working' ? { ...r, activity } : r))), runs.length > 0);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const request = text.trim();
    if (!request || !agent || busy) return;
    const project = projectId ? (projects.find((p) => p.id === projectId) ?? null) : null;
    const id = `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    setRuns((list) => [{ id, agentId: agent.id, agentName: agent.name, text: request, status: 'sending' as const }, ...list].slice(0, 3));
    try {
      const { channel } = await api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [{ kind: 'agent', id: agent.id }] });
      // a fresh tab: the request starts its own conversation instead of landing in the DM's history
      const { conversation } = await api.post<{ conversation: { id: Id } }>(`/api/chat/channels/${channel.id}/conversations`, {});
      patchRun(id, { channelId: channel.id, conversationId: conversation.id });
      const { message } = await api.post<{ message: { id: Id } }>(`/api/chat/channels/${channel.id}/messages`, {
        body: askBody(request, project?.name ?? null),
        conversationId: conversation.id,
        clientId: id,
      });
      patchRun(id, (r) => (r.status === 'sending' ? { ...r, status: 'sent', messageId: message.id } : { ...r, messageId: message.id }));
      setText('');
      if (settings.askAgentId?.[org.id] !== agent.id) onSave({ askAgentId: { ...settings.askAgentId, [org.id]: agent.id } });
      if (!stay) router.history.push(askLink({ channelId: channel.id, conversationId: conversation.id })!);
    } catch (err) {
      patchRun(id, { status: 'failed', note: (err as Error).message });
      toast.error('Nie udało się wysłać prośby', { description: (err as Error).message });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape' && !text) e.currentTarget.blur();
  };

  const setRefs = (el: HTMLTextAreaElement | null) => {
    local.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as { current: HTMLTextAreaElement | null }).current = el;
  };

  if (agentsQ.isSuccess && agents.length === 0) {
    return (
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
        <MessageSquareText className="size-5 text-muted" aria-hidden />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-semibold">Poproś agenta</span> <span className="text-muted">— nie masz jeszcze agenta, któremu można coś zlecić.</span>
        </p>
        <Link to="/agents" className="text-sm font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
          Dodaj agenta
        </Link>
      </Card>
    );
  }

  return (
    <Card className="p-1.5">
      <form onSubmit={(e) => void submit(e)} aria-labelledby={`${ids}-label`}>
        <h2 id={`${ids}-label`} className="sr-only">
          Poproś agenta
        </h2>
        <div className="rounded-[10px] bg-surface-2/60 transition-colors focus-within:bg-surface-2/40 focus-within:ring-2 focus-within:ring-accent/25">
          <label htmlFor={`${ids}-text`} className="sr-only">
            Prośba do agenta
          </label>
          <textarea
            id={`${ids}-text`}
            ref={setRefs}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={8000}
            placeholder={agent ? `Poproś ${agent.name} o…` : 'Poproś agenta o…'}
            aria-describedby={`${ids}-hint`}
            className="field-sizing-content block max-h-48 min-h-12 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[15px] leading-relaxed text-fg placeholder:text-subtle focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1 pb-2">
            <Menu
              items={agents.map((a) => ({
                label: <span className="block max-w-56 truncate">{a.name}</span>,
                icon: <Avatar kind="agent" name="" src={a.avatar} slug={a.slug} size="xs" />,
                hint: a.id === agent?.id ? <Check className="size-4 text-accent-hover" aria-label="wybrany" /> : a.role ? <span className="block max-w-32 truncate">{a.role}</span> : undefined,
                onSelect: () => {
                  setPickedId(a.id);
                  local.current?.focus();
                },
              }))}
              trigger={(p) => (
                <button
                  type="button"
                  {...p}
                  disabled={!agent}
                  aria-label={agent ? `Agent: ${agent.name}. Zmień agenta` : 'Wybierz agenta'}
                  className="inline-flex h-8 max-w-60 min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface py-0.5 pr-2 pl-0.5 text-sm font-medium transition-colors hover:border-accent/50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:opacity-60"
                >
                  {agent ? <Avatar kind="agent" name="" src={agent.avatar} slug={agent.slug} size="xs" /> : <Spinner className="size-4" />}
                  <span className="min-w-0 truncate">{agent?.name ?? 'Agenci…'}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
                </button>
              )}
            />
            {projects.length > 0 && (
              <label className="relative inline-flex min-w-0 items-center">
                <span className="sr-only">Projekt (opcjonalnie)</span>
                <FolderKanban className="pointer-events-none absolute left-2.5 size-3.5 text-muted" aria-hidden />
                <Select value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value || null)} className="h-8 max-w-40 rounded-full sm:max-w-52 py-0 pl-7 text-[13px]">
                  <option value="">Bez projektu</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <span className="flex-1" />
            <span id={`${ids}-hint`} className="hidden items-center gap-1.5 text-xs text-muted md:inline-flex">
              <Kbd>/</Kbd> aby zacząć · na Twoim limicie
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2 pl-1 text-xs text-muted">
              <Switch checked={stay} onChange={(v) => onSave({ askStay: v })} label="Zostań na Pulpicie" />
              <span aria-hidden className="whitespace-nowrap">
                Zostań na Pulpicie
              </span>
            </label>
            <Button
              type="submit"
              size="icon-sm"
              variant="primary"
              className="size-8 rounded-full"
              disabled={!text.trim() || !agent || busy}
              aria-label={agent ? `Wyślij do ${agent.name}` : 'Wyślij'}
              title="Wyślij (Enter)"
            >
              {busy ? <Spinner className="size-4" /> : <ArrowUp className="size-4" />}
            </Button>
          </div>
        </div>
      </form>
      {runs.length > 0 && (
        <ul aria-live="polite" className="mt-1.5 space-y-0.5">
          {runs.map((r) => (
            <AskRow key={r.id} run={r} agent={agents.find((a) => a.id === r.agentId)} onDismiss={() => setRuns((list) => list.filter((x) => x.id !== r.id))} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function AskRow({ run, agent, onDismiss }: { run: AskProgress; agent: AskAgent | undefined; onDismiss: () => void }) {
  const router = useRouter();
  const link = askLink(run);
  const live = run.status === 'sending' || run.status === 'sent' || run.status === 'working';
  return (
    <li className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm">
      <span className={cn('mt-0.5 inline-flex rounded-[32%]', run.status === 'working' && 'hive-ring')}>
        <Avatar kind="agent" name={run.agentName} src={agent?.avatar ?? null} slug={agent?.slug ?? null} size="xs" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          <span className="font-medium">{run.agentName}</span> <span className="text-muted">· {run.text}</span>
        </span>
        <span className={cn('flex items-center gap-1.5 text-xs', run.status === 'failed' ? 'text-danger' : run.status === 'done' ? 'text-success' : 'text-muted')}>
          {live && <Spinner className="size-3" />}
          {STATUS_TEXT[run.status]}
          {run.status === 'working' && run.activity ? ` · ${run.activity}` : ''}
        </span>
        {run.note && <span className="mt-0.5 block line-clamp-2 text-xs text-muted">{run.note}</span>}
      </span>
      {link && (
        <a
          href={link}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            router.history.push(link);
          }}
          className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-link hover:bg-surface-2 hover:text-link-hover"
        >
          Otwórz rozmowę
        </a>
      )}
      {!live && (
        <button type="button" onClick={onDismiss} aria-label="Ukryj" className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg">
          <X className="size-3.5" />
        </button>
      )}
    </li>
  );
}
