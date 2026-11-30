import { useNavigate, useParams } from '@tanstack/react-router';
import { Building2, CalendarDays, ChevronRight, Clock, Globe, Mail, UserRoundX } from 'lucide-react';
import { Avatar, Badge, Card, CardHeader, EmptyState, Spinner, StatusDot, STATUS_LABEL } from '@/ui';
import { useSession } from '../session';
import { useMemberProfile, useOrgAgents } from './api';
import { ORG_ROLE_LABEL, localTimeHint, memberSince, statusLine, timeZoneLabel } from './format';
import { InfoRow, PersonActions, PresenceLine, useMinuteClock } from './parts';
import { profileMessages } from './messages';

/** /people/$userId — a person's profile in the current org */
export function PersonPage() {
  const { userId } = useParams({ strict: false }) as { userId: string };
  const { user: me } = useSession();
  const navigate = useNavigate();
  const q = useMemberProfile(userId);
  const agents = useOrgAgents();
  const now = useMinuteClock();
  const { t } = profileMessages.useT();

  if (q.isLoading)
    return (
      <div className="grid h-full place-items-center" role="status" aria-label={t('loading')}>
        <Spinner className="size-6" />
      </div>
    );
  const m = q.data;
  if (!m) return <EmptyState className="h-full" icon={<UserRoundX />} title={t('notFound')} description={(q.error as Error | null)?.message ?? t('notFoundBody')} />;

  const u = m.user;
  const status = statusLine(u);
  const local = localTimeHint(u.timezone, undefined, now);
  const owned = (agents.data ?? []).filter((a) => (a.ownerId ?? a.authorId) === u.id && !a.archivedAt);
  const isMe = u.id === me.id;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
          <Avatar name={u.name} src={u.avatarUrl} size="xl" />
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl leading-tight font-bold break-words">{u.name}</h1>
            {u.title && <p className="mt-0.5 text-muted">{u.title}</p>}
            <PresenceLine userId={u.id} timezone={u.timezone} className="mt-2" />
          </div>
          <PersonActions userId={u.id} onProfilePage size="md" />
        </div>
        {status && (
          <p className="border-t border-border bg-surface-2/60 px-5 py-3 text-sm sm:px-6">
            <span className="sr-only">{t('statusPrefix')}</span>
            {status}
          </p>
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title={t('info')} />
          <dl className="space-y-3 p-4">
            <InfoRow icon={<Mail />} label={t('email')}>
              <a href={`mailto:${u.email}`} className="text-accent-hover underline-offset-2 hover:underline dark:text-accent">
                {u.email}
              </a>
            </InfoRow>
            <InfoRow icon={<Building2 />} label={t('orgRole')}>
              {ORG_ROLE_LABEL[m.role]}
            </InfoRow>
            <InfoRow icon={<CalendarDays />} label={t('memberSince')}>
              {memberSince(m.joinedAt)}
            </InfoRow>
            <InfoRow icon={<Globe />} label={t('timezone')}>
              {u.timezone ? timeZoneLabel(u.timezone, now) : <span className="text-muted">{t('notSet')}</span>}
            </InfoRow>
            {local && (
              <InfoRow icon={<Clock />} label={t('localTime')}>
                <span className="tabular-nums">{local.time}</span>
                {local.diff && <span className="text-muted"> · {local.diff}</span>}
              </InfoRow>
            )}
          </dl>
        </Card>

        <Card>
          <CardHeader title={isMe ? t('agents.mine') : t('agents.theirs')} description={owned.length && !isMe ? t('agents.theirsDescription') : undefined} />
          {agents.isLoading ? (
            <div className="grid h-24 place-items-center">
              <Spinner className="size-5" />
            </div>
          ) : owned.length === 0 ? (
            <p className="p-4 text-sm text-muted">{isMe ? t('agents.mineEmpty') : t('agents.theirsEmpty')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {owned.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2"
                    onClick={() => void navigate({ to: '/agents/$agentId', params: { agentId: a.id } } as never)}
                  >
                    <Avatar name={a.name} src={a.avatar} slug={a.slug} kind="agent" size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{a.name}</span>
                      <span className="block truncate text-xs text-muted">{a.role || t('agent')}</span>
                    </span>
                    {a.disabledAt ? (
                      <Badge tone="danger">{t('disabled')}</Badge>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                        <StatusDot status={a.status} className="size-2" />
                        <span className="hidden sm:inline">{STATUS_LABEL[a.status]}</span>
                      </span>
                    )}
                    <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
