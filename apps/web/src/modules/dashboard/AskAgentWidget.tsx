import { openedDmResponseSchema, openedConversationResponseSchema, sentMessageResponseSchema, agentsResponseSchema } from '@hive/contracts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ArrowUp, Check, ChevronDown, House, ListChecks, MessageSquareText, X } from 'lucide-react';
import type { DashboardSettings, Id, Message } from '@hive/contracts';
import { api, isModalOpen, isTypingEvent, lazyRecord, ModuleSlot, useMediaQuery, useSession, useWsEvent } from '@/shell';
import { Avatar, Button, cn, Kbd, Menu, Spinner, Switch, toast, type MenuItem } from '@/ui';
import { askableAgents, askBody, askLink, askOnMessage, defaultAgent, isAskKey, type AskAgent, type AskProgress } from './ask';
import { dashboardMessages } from './messages';
import { homeMessages } from './home.messages';

const STATUS_TEXT = lazyRecord(['sending', 'sent', 'working', 'done', 'failed'] as const satisfies readonly AskProgress['status'][], (s) => dashboardMessages.t(`ask.${s}`));

const PHONE_QUERY = '(max-width: 639.98px)';

interface PhoneToggle {
  on: boolean;
  label: string;
  toggle: () => void;
  fixed?: boolean;
}

function phoneOptions({ plan, stay }: { plan: PhoneToggle; stay: PhoneToggle }): MenuItem[] {
  const row = (o: PhoneToggle, icon: ReactNode): MenuItem => ({
    label: o.label,
    icon,
    hint: o.on ? <Check className="size-4 text-accent-hover" aria-hidden /> : undefined,
    disabled: o.fixed ?? false,
    onSelect: o.toggle,
  });
  return [{ type: 'separator' }, row(plan, <ListChecks />), row(stay, <House />)];
}

function AgentMenu({ agents, agent, extra, onPick }: { agents: AskAgent[]; agent: AskAgent | null | undefined; extra: MenuItem[]; onPick: (id: Id) => void }) {
  const { t } = dashboardMessages.useT();
  return (
    <Menu
      items={[
        ...agents.map((a) => ({
          label: <span className="block max-w-56 truncate">{a.name}</span>,
          icon: <Avatar kind="agent" name="" src={a.avatar} slug={a.slug} size="xs" />,
          hint: a.id === agent?.id ? <Check className="size-4 text-accent-hover" aria-label={t('ask.picked')} /> : a.role ? <span className="block max-w-32 truncate">{a.role}</span> : undefined,
          onSelect: () => onPick(a.id),
        })),
        ...extra,
      ]}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          size="sm"
          disabled={!agent}
          aria-label={agent ? t('ask.changeAgent', { name: agent.name }) : t('ask.pickAgent')}
          className="max-w-60 min-w-0 shrink gap-1.5 border border-line bg-bg pr-1.5 pl-1 text-ink hover:text-ink"
        >
          {agent ? <Avatar kind="agent" name="" src={agent.avatar} slug={agent.slug} size="xs" /> : <Spinner className="size-4" />}
          <span className="min-w-0 truncate">{agent?.name ?? t('ask.agents')}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
        </Button>
      )}
    />
  );
}

export function AskAgentWidget({ settings, onSave }: { settings: DashboardSettings; onSave: (patch: Partial<DashboardSettings>) => void }) {
  const { t, rich } = dashboardMessages.useT();
  const { org, project } = useSession();
  const router = useRouter();
  const ids = useId();
  const agentsQ = useQuery({
    queryKey: ['dashboard', org.id, 'ask-agents'],
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
    staleTime: 60_000,
  });
  const agents = useMemo(() => askableAgents(agentsQ.data ?? []), [agentsQ.data]);
  const [pickedId, setPickedId] = useState<Id | null>(null);
  const agent = (pickedId ? agents.find((a) => a.id === pickedId) : undefined) ?? defaultAgent(agents, settings.askAgentId?.[org.id], project?.id ?? null);
  const home = homeMessages.useT();
  const [text, setText] = useState('');
  const [planPicked, setPlanPicked] = useState(false);
  const planAlways = agent?.planFirst === true;
  const planFirst = planAlways || planPicked;
  const [focused, setFocused] = useState(false);
  const showHint = !focused && !text;
  const stay = settings.askStay === true;
  const [runs, setRuns] = useState<AskProgress[]>([]);
  const busy = runs.some((r) => r.status === 'sending');
  const canSend = !!text.trim() && !!agent && !busy;
  const local = useRef<HTMLTextAreaElement | null>(null);
  const phone = useMediaQuery(PHONE_QUERY);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const box = local.current;
      if (!box || e.defaultPrevented || !isAskKey(e) || isTypingEvent(e) || isModalOpen()) return;
      e.preventDefault();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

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
    const id = `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    setRuns((list) => [{ id, agentId: agent.id, agentName: agent.name, text: request, status: 'sending' as const }, ...list].slice(0, 3));
    try {
      const { channel } = await api.post('/api/chat/dms', { members: [{ kind: 'agent', id: agent.id }] }, openedDmResponseSchema);
      const { conversation } = await api.post(`/api/chat/channels/${channel.id}/conversations`, {}, openedConversationResponseSchema);
      patchRun(id, { channelId: channel.id, conversationId: conversation.id });
      const body = { body: askBody(request, project?.name ?? null), conversationId: conversation.id, clientId: id, ...(planPicked && !planAlways ? { planFirst: true } : {}) };
      const { message } = await api.post(`/api/chat/channels/${channel.id}/messages`, body, sentMessageResponseSchema);
      patchRun(id, (r) => (r.status === 'sending' ? { ...r, status: 'sent', messageId: message.id } : { ...r, messageId: message.id }));
      setText('');
      setPlanPicked(false);
      if (settings.askAgentId?.[org.id] !== agent.id) onSave({ askAgentId: { ...settings.askAgentId, [org.id]: agent.id } });
      if (!stay) router.history.push(askLink({ channelId: channel.id, conversationId: conversation.id })!);
    } catch (err) {
      patchRun(id, { status: 'failed', note: (err as Error).message });
      toast.error(t('ask.sendFailed'), { description: (err as Error).message });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape' && !text) e.currentTarget.blur();
  };

  if (agentsQ.isSuccess && agents.length === 0) {
    return (
      <div className="card-quiet flex flex-wrap items-center gap-3 px-3 py-2.5">
        <span className="card-quiet-icon" aria-hidden>
          <MessageSquareText />
        </span>
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-semibold">{t('ask.title')}</span>: <span className="text-muted">{t('ask.noAgents')}</span>
        </p>
        <Link to="/agents" className="text-sm font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
          {t('ask.addAgent')}
        </Link>
      </div>
    );
  }

  return (
    <div>
      <form onSubmit={(e) => void submit(e)} aria-labelledby={`${ids}-label`}>
        <h2 id={`${ids}-label`} className="sr-only">
          {t('ask.title')}
        </h2>
        <div className="rounded-xl border border-line-strong bg-panel px-3 pt-3 pb-2.5 transition-[border-color,box-shadow] duration-150 focus-within:ring-[3px] focus-within:ring-ring/15 motion-reduce:transition-none sm:px-3.5 sm:pt-3.5">
          <label htmlFor={`${ids}-text`} className="sr-only">
            {t('ask.field')}
          </label>
          <textarea
            id={`${ids}-text`}
            ref={local}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            maxLength={8000}
            placeholder={agent ? t('ask.placeholderAgent', { name: agent.name }) : t('ask.placeholder')}
            aria-describedby={showHint ? `${ids}-hint` : undefined}
            className="field-sizing-content block max-h-48 min-h-9 w-full resize-none bg-transparent pb-1 text-base text-ink caret-ring outline-none placeholder:text-muted pointer-coarse:text-base"
          />
          <div className="flex flex-wrap items-center gap-1.5 max-sm:flex-nowrap">
            <AgentMenu
              agents={agents}
              agent={agent}
              extra={
                phone
                  ? phoneOptions({
                      plan: { on: planFirst, fixed: planAlways, label: home.t('composer.planFirst'), toggle: () => setPlanPicked((v) => !v) },
                      stay: { on: stay, label: t('ask.stay'), toggle: () => onSave({ askStay: !stay }) },
                    })
                  : []
              }
              onPick={(id) => {
                setPickedId(id);
                local.current?.focus();
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={planFirst}
              disabled={!agent || planAlways}
              title={planAlways ? home.t('composer.planAlways') : home.t('composer.planFirstHint')}
              icon={<ListChecks className="size-3.5" aria-hidden />}
              onClick={() => setPlanPicked((v) => !v)}
              className={cn('border border-line max-sm:hidden', planFirst && 'border-line-strong bg-selected text-ink disabled:opacity-100')}
            >
              {home.t('composer.planFirst')}
            </Button>
            {agent && (
              <span className="contents max-sm:hidden">
                <ModuleSlot name="dashboard.ask.tools" props={{ agentId: agent.id, projectId: project?.id ?? null }} />
              </span>
            )}
            <span className="flex-1" />
            {showHint && (
              <span id={`${ids}-hint`} className="hidden items-center gap-1.5 text-xs text-muted xl:inline-flex">
                {rich('ask.hint', { key: <Kbd>/</Kbd> })}
              </span>
            )}
            <span className="ml-auto inline-flex items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 pl-1 text-xs text-muted max-sm:hidden">
                <Switch checked={stay} onChange={(v) => onSave({ askStay: v })} label={t('ask.stay')} />
                <span aria-hidden className="whitespace-nowrap">
                  {t('ask.stay')}
                </span>
              </label>
              <span className="text-xs whitespace-nowrap text-subtle" title={home.t('composer.payerHint')}>
                {home.t('composer.payer')}
              </span>
              <Button
                type="submit"
                size="icon"
                variant={canSend || busy ? 'primary' : 'ghost'}
                className={cn('shrink-0', !canSend && !busy && 'bg-selected text-subtle disabled:opacity-100')}
                disabled={!canSend}
                aria-label={agent ? t('ask.sendTo', { name: agent.name }) : t('ask.send')}
                title={t('ask.sendTitle')}
              >
                {busy ? <Spinner className="size-4" /> : <ArrowUp className="size-4" strokeWidth={2.25} />}
              </Button>
            </span>
          </div>
        </div>
      </form>
      {runs.length > 0 && (
        <ul aria-live="polite" className="mt-2 divide-y divide-line overflow-hidden rounded-xl border border-line">
          {runs.map((r) => (
            <AskRow key={r.id} run={r} agent={agents.find((a) => a.id === r.agentId)} onDismiss={() => setRuns((list) => list.filter((x) => x.id !== r.id))} />
          ))}
        </ul>
      )}
    </div>
  );
}

function AskRow({ run, agent, onDismiss }: { run: AskProgress; agent: AskAgent | undefined; onDismiss: () => void }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const link = askLink(run);
  const live = run.status === 'sending' || run.status === 'sent' || run.status === 'working';
  return (
    <li className="flex items-start gap-2.5 px-4 py-2 text-sm">
      <span className="mt-0.5 inline-flex">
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
          className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-link hover:bg-hover hover:text-link-hover"
        >
          {t('ask.openConversation')}
        </a>
      )}
      {!live && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('ask.dismiss')}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-hover hover:text-fg pointer-coarse:size-10"
        >
          <X className="size-3.5" />
        </button>
      )}
    </li>
  );
}
