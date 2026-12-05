import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Bot, ListTodo, MessageSquare, Pencil, UserRound } from 'lucide-react';
import type { AgentDetails, Id, PresenceStatus } from '@hive/contracts';
import { usePresence } from '@/lib/hooks';
import { Badge, Button, StatusDot, STATUS_LABEL, cn } from '@/ui';
import { useSession } from '../session';
import { useStartDm } from './api';
import { localTimeHint } from './format';
import { profileMessages } from './messages';

/** re-render once a minute (local time on profiles) */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** "● Available · 14:05 local time" */
export function PresenceLine({ userId, timezone, className }: { userId: Id; timezone?: string | null | undefined; className?: string }) {
  const presence: PresenceStatus = usePresence(userId);
  const now = useMinuteClock();
  const local = localTimeHint(timezone, undefined, now);
  return (
    <p className={cn('flex flex-wrap items-center gap-x-1.5 text-xs text-muted', className)}>
      <span className="inline-flex items-center gap-1.5">
        <StatusDot status={presence} className="size-2" />
        {STATUS_LABEL[presence]}
      </span>
      {local && (
        <>
          <span aria-hidden>·</span>
          <span className="tabular-nums" title={local.diff ?? undefined}>
            {profileMessages.t('localTimeOf', { time: local.time })}
          </span>
        </>
      )}
    </p>
  );
}

/** the person's presence as a chip (the profile page header, like the agent page's state chip) */
export function PresenceBadge({ userId }: { userId: Id }) {
  const presence: PresenceStatus = usePresence(userId);
  return (
    <Badge dot={false}>
      <span aria-hidden className="inline-flex">
        <StatusDot status={presence} className="size-1.5" />
      </span>
      {STATUS_LABEL[presence]}
    </Badge>
  );
}

/** a labelled line in the profile details (icon + term + value) */
export function InfoRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 shrink-0 text-subtle [&>svg]:size-4" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-subtle">{label}</dt>
        <dd className="text-sm break-words text-fg">{children}</dd>
      </div>
    </div>
  );
}

/** skill / app slugs as badges, the rest folded into "+3" */
export function SlugBadges({ slugs, max = 6 }: { slugs: string[]; max?: number }) {
  const shown = slugs.slice(0, max);
  const rest = slugs.length - shown.length;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((s) => (
        <Badge key={s}>{s}</Badge>
      ))}
      {rest > 0 && <Badge title={slugs.slice(max).join(', ')}>+{rest}</Badge>}
    </span>
  );
}

export interface ActionOptions {
  /** called before navigating away (close the card) */
  onAction?: () => void;
  /** the full profile page is already open: no "Open profile" */
  onProfilePage?: boolean;
  size?: 'sm' | 'md';
  /** buttons share the row evenly (profile card) */
  stretch?: boolean;
  /** label of the full-profile button (default "Open profile") */
  profileLabel?: string;
}

export function PersonActions({ userId, onAction, onProfilePage, size = 'sm', stretch = false, profileLabel = profileMessages.t('openProfile') }: { userId: Id } & ActionOptions) {
  const { user } = useSession();
  const navigate = useNavigate();
  const dm = useStartDm();
  const me = userId === user.id;
  const go = (to: string, params?: Record<string, string>, search?: Record<string, string>) => {
    onAction?.();
    void navigate({ to, ...(params ? { params } : {}), ...(search ? { search } : {}) } as never);
  };
  return (
    <div className="flex flex-wrap gap-2">
      {me ? (
        <Button
          className={stretch ? 'flex-auto whitespace-nowrap' : undefined}
          size={size}
          variant="primary"
          icon={<Pencil className="size-3.5" />}
          onClick={() => go('/settings', undefined, { tab: 'profile' })}
        >
          {profileMessages.t('editProfile')}
        </Button>
      ) : (
        <Button
          className={stretch ? 'flex-auto whitespace-nowrap' : undefined}
          size={size}
          variant="primary"
          icon={<MessageSquare className="size-3.5" />}
          loading={dm.isPending}
          onClick={() => dm.mutate({ kind: 'user', id: userId }, { onSuccess: () => onAction?.() })}
        >
          {profileMessages.t('writeMessage')}
        </Button>
      )}
      {!onProfilePage && (
        <Button
          className={stretch ? 'flex-auto whitespace-nowrap' : undefined}
          size={size}
          variant="outline"
          icon={<UserRound className="size-3.5" />}
          onClick={() => go('/people/$userId', { userId })}
        >
          {profileLabel}
        </Button>
      )}
    </div>
  );
}

export function AgentActions({ agent, onAction, size = 'sm', stretch = false }: { agent: Pick<AgentDetails, 'id' | 'disabledAt'> } & ActionOptions) {
  const navigate = useNavigate();
  const dm = useStartDm();
  const go = (search?: Record<string, string>) => {
    onAction?.();
    void navigate({ to: '/agents/$agentId', params: { agentId: agent.id }, ...(search ? { search } : {}) } as never);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        className={stretch ? 'flex-auto whitespace-nowrap' : undefined}
        size={size}
        variant="primary"
        icon={<MessageSquare className="size-3.5" />}
        loading={dm.isPending}
        onClick={() => dm.mutate({ kind: 'agent', id: agent.id }, { onSuccess: () => onAction?.() })}
      >
        {profileMessages.t('writeMessage')}
      </Button>
      <Button
        className={stretch ? 'flex-auto whitespace-nowrap' : undefined}
        size={size}
        variant="outline"
        icon={<ListTodo className="size-3.5" />}
        disabled={Boolean(agent.disabledAt)}
        title={agent.disabledAt ? profileMessages.t('agentDisabled') : undefined}
        onClick={() => go({ task: '1' })}
      >
        {profileMessages.t('assignTask')}
      </Button>
      <Button className={stretch ? 'flex-auto whitespace-nowrap' : undefined} size={size} variant="ghost" icon={<Bot className="size-3.5" />} onClick={() => go()}>
        {profileMessages.t('openAgent')}
      </Button>
    </div>
  );
}
