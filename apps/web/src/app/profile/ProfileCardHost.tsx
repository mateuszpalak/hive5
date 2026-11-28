import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouterState } from '@tanstack/react-router';
import { AlertCircle, Building2, Clock, Mail, ShieldCheck, Sparkles, UserCheck, Wrench } from 'lucide-react';
import { AGENT_PERMISSION_LABELS, type AgentDetails, type Id } from '@hive/contracts';
import { useAgentMood } from '@/lib/agent-mood';
import { Avatar, Badge, Spinner, StatusDot, StatusText, STATUS_LABEL, agentStatus, cn } from '@/ui';
import { useAgentProfile, useMemberProfile, useOrgMembers } from './api';
import { ORG_ROLE_LABEL, localTimeHint, statusLine } from './format';
import { AgentActions, InfoRow, PersonActions, PresenceLine, SlugBadges, useMinuteClock } from './parts';
import { closeProfileCard, openProfileCard, useProfileCard } from './store';

const GAP = 8;
const MARGIN = 12;
const FOCUSABLE = 'a[href],button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex="-1"])';

/**
 * The profile card of a person or an agent, opened by `ProfileTrigger` (names and avatars in chat,
 * member lists, DMs). A non-modal popover next to the trigger (a bottom sheet on phones): focus
 * moves into it, Tab stays inside, Esc closes and gives focus back to the trigger.
 */
export function ProfileCardHost() {
  const card = useProfileCard();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => closeProfileCard(), [pathname]);
  if (!card) return null;
  return <ProfileCardPopover key={`${card.target.kind}:${card.target.id}`} anchor={card.anchor} kind={card.target.kind} id={card.target.id} />;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

function ProfileCardPopover({ anchor, kind, id }: { anchor: HTMLElement; kind: 'user' | 'agent'; id: Id }) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const narrow = useNarrow();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const place = useCallback(() => {
    const el = panel.current;
    if (!el || narrow) return;
    if (!anchor.isConnected) return closeProfileCard();
    const r = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = el;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // below the trigger, flipped above when it does not fit; next to it when neither does
    let top = r.bottom + GAP;
    if (top + h > vh - MARGIN) top = r.top - GAP - h >= MARGIN ? r.top - GAP - h : Math.max(MARGIN, vh - MARGIN - h);
    const left = Math.min(Math.max(MARGIN, r.left), vw - MARGIN - w);
    setPos({ top, left });
  }, [anchor, narrow]);

  useLayoutEffect(() => {
    place();
    if (!panel.current) return;
    const ro = new ResizeObserver(place);
    ro.observe(panel.current);
    return () => ro.disconnect();
  }, [place]);

  useEffect(() => {
    const onScroll = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return;
      place();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [place]);

  // focus in, Tab trap, Esc, outside click
  useEffect(() => {
    const el = panel.current;
    el?.focus({ preventScroll: true });
    const focusables = () => [...(el?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeProfileCard();
        anchor.focus({ preventScroll: true });
        return;
      }
      if (e.key !== 'Tab' || !el?.contains(document.activeElement)) return;
      const els = focusables();
      if (els.length === 0) return e.preventDefault();
      const first = els[0]!;
      const last = els.at(-1)!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (el?.contains(t) || anchor.contains(t)) return;
      closeProfileCard();
    };
    // window capture runs before the document-level handlers of a Dialog the card was opened from
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [anchor]);

  const body = kind === 'user' ? <PersonCard userId={id} titleId={titleId} /> : <AgentCard agentId={id} titleId={titleId} anchor={anchor} />;

  return createPortal(
    <>
      {narrow && <div aria-hidden className="fixed inset-0 z-[60] animate-fade-in bg-black/40" />}
      <div
        ref={panel}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-profile-card=""
        className={cn(
          'fixed z-[60] border border-border bg-surface text-fg shadow-pop outline-none',
          narrow
            ? 'inset-x-0 bottom-0 max-h-[85dvh] animate-rise-in overflow-y-auto rounded-t-2xl pb-[max(env(safe-area-inset-bottom),12px)]'
            : 'w-[22rem] max-w-[calc(100vw-24px)] animate-pop-in rounded-2xl',
        )}
        style={narrow ? undefined : { top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
      >
        {narrow && <div aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-border" />}
        {body}
      </div>
    </>,
    document.body,
  );
}

function CardState({ loading, error }: { loading: boolean; error: unknown }) {
  if (loading)
    return (
      <div className="grid h-40 place-items-center" role="status" aria-label="Wczytywanie profilu">
        <Spinner className="size-5" />
      </div>
    );
  return (
    <div className="flex items-start gap-2 p-4 text-sm text-muted" role="alert">
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <p>{(error as Error | null)?.message ?? 'Nie udało się wczytać profilu.'}</p>
    </div>
  );
}

function PersonCard({ userId, titleId }: { userId: Id; titleId: string }) {
  const q = useMemberProfile(userId);
  const now = useMinuteClock();
  const m = q.data;
  if (!m) return <CardState loading={q.isLoading} error={q.error} />;
  const u = m.user;
  const status = statusLine(u);
  const local = localTimeHint(u.timezone, undefined, now);
  return (
    <div>
      <div className="flex items-start gap-3 p-4 pb-3">
        <Avatar name={u.name} src={u.avatarUrl} size="xl" />
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 id={titleId} className="font-display text-lg leading-tight font-bold break-words">
            {u.name}
          </h2>
          {u.title && <p className="mt-0.5 text-sm text-muted">{u.title}</p>}
          <PresenceLine userId={userId} className="mt-1.5" />
        </div>
      </div>
      {status && (
        <p className="mx-4 mb-3 rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg ring-1 ring-border/60 ring-inset">
          <span className="sr-only">Status: </span>
          {status}
        </p>
      )}
      <dl className="space-y-2.5 border-t border-border px-4 py-3">
        <InfoRow icon={<Mail />} label="E-mail">
          <a href={`mailto:${u.email}`} className="text-accent-hover underline-offset-2 hover:underline dark:text-accent">
            {u.email}
          </a>
        </InfoRow>
        <InfoRow icon={<Building2 />} label="Rola w organizacji">
          {ORG_ROLE_LABEL[m.role]}
        </InfoRow>
        {local && (
          <InfoRow icon={<Clock />} label="Czas lokalny">
            <span className="tabular-nums">{local.time}</span>
            {local.diff && <span className="text-muted"> · {local.diff}</span>}
          </InfoRow>
        )}
      </dl>
      <div className="border-t border-border p-3">
        <PersonActions userId={userId} onAction={closeProfileCard} stretch />
      </div>
    </div>
  );
}

function AgentStatusLine({ agent }: { agent: AgentDetails }) {
  if (agent.disabledAt) return <Badge tone="danger">Wyłączony</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <StatusDot status={agent.status} className="size-2" />
      {STATUS_LABEL[agent.status]}
    </span>
  );
}

function AgentCard({ agentId, titleId, anchor }: { agentId: Id; titleId: string; anchor: HTMLElement }) {
  const q = useAgentProfile(agentId);
  const members = useOrgMembers();
  const agent = q.data?.agent;
  const mood = useAgentMood(agentId, agent?.status);
  if (!agent) return <CardState loading={q.isLoading} error={q.error} />;
  const ownerId = agent.ownerId ?? agent.authorId;
  const owner = ownerId ? members.data?.members.find((m) => m.userId === ownerId) : undefined;
  const permission = AGENT_PERMISSION_LABELS[agent.permissions];
  return (
    <div>
      <div className="flex items-start gap-3 p-4 pb-3">
        <Avatar name={agent.name} src={agent.avatar} slug={agent.slug} kind="agent" size="xl" mood={mood} />
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 id={titleId} className="flex flex-wrap items-baseline gap-x-2 font-display text-lg leading-tight font-bold break-words">
            {agent.name}
            <span className="rounded bg-info-soft px-1 font-sans text-[10px] font-semibold tracking-wide text-info uppercase">agent</span>
          </h2>
          {agent.role && <p className="mt-0.5 text-sm text-muted">{agent.role}</p>}
          <div className="mt-1.5">
            <AgentStatusLine agent={agent} />
          </div>
        </div>
      </div>
      {agentStatus(agent) && (
        <p className="mx-4 mb-3 flex rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg ring-1 ring-border/60 ring-inset">
          <StatusText status={agentStatus(agent)} until />
        </p>
      )}
      {agent.description && <p className="mx-4 mb-3 line-clamp-3 text-sm text-muted">{agent.description}</p>}
      <dl className="space-y-2.5 border-t border-border px-4 py-3">
        <InfoRow icon={<Sparkles />} label="Model">
          {agent.provider} · {agent.model}
        </InfoRow>
        <InfoRow icon={<ShieldCheck />} label="Uprawnienia">
          <span title={permission.description}>{permission.label}</span>
        </InfoRow>
        {ownerId && (
          <InfoRow icon={<UserCheck />} label="Właściciel">
            {owner ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md text-left hover:underline"
                onClick={() => openProfileCard({ kind: 'user', id: owner.userId }, anchor)}
                aria-label={`Właściciel: ${owner.user.name} — pokaż profil`}
              >
                <Avatar name={owner.user.name} src={owner.user.avatarUrl} size="xs" />
                {owner.user.name}
              </button>
            ) : (
              <span className="text-muted">{members.isLoading ? '…' : 'Osoba spoza organizacji'}</span>
            )}
          </InfoRow>
        )}
        {agent.skills.length > 0 && (
          <InfoRow icon={<Wrench />} label="Umiejętności">
            <SlugBadges slugs={agent.skills} />
          </InfoRow>
        )}
      </dl>
      <div className="border-t border-border p-3">
        <AgentActions agent={agent} onAction={closeProfileCard} stretch />
      </div>
    </div>
  );
}
