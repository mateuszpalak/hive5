import { AlertCircle, Building2, Clock, Mail } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { Avatar, Spinner } from '@/ui';
import { useMemberProfile } from './api';
import { ORG_ROLE_LABEL, localTimeHint, statusLine } from './format';
import { InfoRow, PersonActions, PresenceLine, useMinuteClock } from './parts';
import { profileMessages } from './messages';

export function CardState({ loading, error }: { loading: boolean; error: unknown }) {
  if (loading)
    return (
      <div className="grid h-40 place-items-center" role="status" aria-label={profileMessages.t('loading')}>
        <Spinner className="size-5" />
      </div>
    );
  return (
    <div className="flex items-start gap-2 p-4 text-sm text-muted" role="alert">
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <p>{(error as Error | null)?.message ?? profileMessages.t('loadFailed')}</p>
    </div>
  );
}

export interface PersonProfileCardProps {
  userId: Id;
  /** id for the name heading (the popover is labelled by it) */
  titleId?: string;
  /** called before an action navigates away (closes the popover) */
  onAction?: () => void;
  /** label of the full-profile button (default "Open profile") */
  fullProfileLabel?: string;
  /** the name's heading level (default h2: the popover's title; h3 under the sidebar's own heading) */
  heading?: 'h2' | 'h3';
}

/**
 * A person's compact profile: avatar, name, title, presence and local time, status, e-mail, org
 * role, "Write a message" and the full profile. The body of the profile popover and of the chat's
 * right-sidebar profile (PLQ-463); draws no surface of its own.
 */
export function PersonProfileCard({ userId, titleId, onAction, fullProfileLabel, heading: Heading = 'h2' }: PersonProfileCardProps) {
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
          <Heading id={titleId} className="font-display text-lg leading-tight font-bold break-words">
            {u.name}
          </Heading>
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
        <InfoRow icon={<Building2 />} label={profileMessages.t('orgRole')}>
          {ORG_ROLE_LABEL[m.role]}
        </InfoRow>
        {local && (
          <InfoRow icon={<Clock />} label={profileMessages.t('localTime')}>
            <span className="tabular-nums">{local.time}</span>
            {local.diff && <span className="text-muted"> · {local.diff}</span>}
          </InfoRow>
        )}
      </dl>
      <div className="border-t border-border p-3">
        <PersonActions userId={userId} stretch {...(onAction ? { onAction } : {})} {...(fullProfileLabel ? { profileLabel: fullProfileLabel } : {})} />
      </div>
    </div>
  );
}
