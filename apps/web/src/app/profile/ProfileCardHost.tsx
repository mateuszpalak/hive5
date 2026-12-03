import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useRouterState } from '@tanstack/react-router';
import { ShieldCheck, Sparkles, UserCheck, Wrench } from 'lucide-react';
import type { AgentDetails, Id } from '@hive/contracts';
import { useAgentMood } from '@/lib/agent-mood';
import { Avatar, Badge, StatusDot, StatusText, STATUS_LABEL, agentStatus, cn, usePresence, type PresenceState } from '@/ui';
import { useAgentProfile, useOrgMembers } from './api';
import { AgentActions, InfoRow, SlugBadges } from './parts';
import { CardState, PersonProfileCard } from './PersonProfile';
import { closeProfileCard, openProfileCard, useProfileCard } from './store';
import { profileMessages } from './messages';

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
  // the last card stays mounted (inert) while it animates out
  const [last, setLast] = useState(card);
  if (card && card !== last) setLast(card);
  const presence = usePresence(card !== null);
  const shown = card ?? last;
  if (!presence.mounted || !shown) return null;
  return <ProfileCardPopover key={`${shown.target.kind}:${shown.target.id}`} anchor={shown.anchor} kind={shown.target.kind} id={shown.target.id} state={presence.state} presenceRef={presence.ref} />;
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

function ProfileCardPopover({ anchor, kind, id, state, presenceRef }: { anchor: HTMLElement; kind: 'user' | 'agent'; id: Id; state: PresenceState; presenceRef: Ref<HTMLDivElement> }) {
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

  // focus in, Tab trap, Esc, outside click (none of it while the card animates out)
  const open = state === 'open';
  useEffect(() => {
    if (!open) return;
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
  }, [anchor, open]);

  const body = kind === 'user' ? <PersonProfileCard userId={id} titleId={titleId} onAction={closeProfileCard} /> : <AgentCard agentId={id} titleId={titleId} anchor={anchor} />;

  return createPortal(
    <div ref={presenceRef}>
      {narrow && <div aria-hidden data-state={state} className="fixed inset-0 z-[60] motion-fade bg-black/40" />}
      <div
        ref={panel}
        data-state={state}
        inert={!open}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-profile-card=""
        className={cn(
          'fixed z-[60] border border-border bg-surface text-fg shadow-pop outline-none',
          narrow
            ? 'inset-x-0 bottom-0 max-h-[85dvh] motion-sheet overflow-y-auto rounded-t-2xl pb-[max(env(safe-area-inset-bottom),12px)]'
            : 'w-[22rem] max-w-[calc(100vw-24px)] motion-drop rounded-2xl',
        )}
        style={narrow ? undefined : { top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
      >
        {narrow && <div aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-border" />}
        {body}
      </div>
    </div>,
    document.body,
  );
}

function AgentStatusLine({ agent }: { agent: AgentDetails }) {
  if (agent.disabledAt) return <Badge tone="danger">{profileMessages.t('disabled')}</Badge>;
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
  // web translation of `AGENT_PERMISSION_LABELS` (PLQ-478)
  const permission = { label: profileMessages.t(`permission.${agent.permissions}`), description: profileMessages.t(`permission.${agent.permissions}.description`) };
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
        <InfoRow icon={<Sparkles />} label={profileMessages.t('model')}>
          {agent.provider} · {agent.model}
        </InfoRow>
        <InfoRow icon={<ShieldCheck />} label={profileMessages.t('permissions')}>
          <span title={permission.description}>{permission.label}</span>
        </InfoRow>
        {ownerId && (
          <InfoRow icon={<UserCheck />} label={profileMessages.t('owner')}>
            {owner ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md text-left hover:underline"
                onClick={() => openProfileCard({ kind: 'user', id: owner.userId }, anchor)}
                aria-label={profileMessages.t('ownerShow', { name: owner.user.name })}
              >
                <Avatar name={owner.user.name} src={owner.user.avatarUrl} size="xs" />
                {owner.user.name}
              </button>
            ) : (
              <span className="text-muted">{members.isLoading ? '…' : profileMessages.t('outsider')}</span>
            )}
          </InfoRow>
        )}
        {agent.skills.length > 0 && (
          <InfoRow icon={<Wrench />} label={profileMessages.t('skills')}>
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
