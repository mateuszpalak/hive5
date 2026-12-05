import type { ReactNode } from 'react';
import { useParams } from '@tanstack/react-router';
import { Building2, CalendarDays, Clock, Globe, Mail, UserRoundX } from 'lucide-react';
import { Avatar, Badge, EmptyState, ListEmpty, ListGroup, ListRow, ListSection, Spinner, StatusDot, STATUS_LABEL } from '@/ui';
import { useSession } from '../session';
import { useMemberProfile, useOrgAgents } from './api';
import { ORG_ROLE_LABEL, localTimeHint, memberSince, statusLine, timeZoneLabel } from './format';
import { PersonActions, PresenceBadge, useMinuteClock } from './parts';
import { profileMessages } from './messages';

/** one fact of the "Information" list: a quiet stat row, the label muted on the left, the value on the right */
function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5">
      <span className="shrink-0 text-muted [&>svg]:size-4" aria-hidden>
        {icon}
      </span>
      <dt className="min-w-0 flex-1 text-sm text-muted">{label}</dt>
      <dd className="max-w-full min-w-0 text-sm break-words text-fg sm:text-right">{children}</dd>
    </div>
  );
}

/** /people/$userId: a person's profile in the current org (flat like the agent page, D69) */
export function PersonPage() {
  const { userId } = useParams({ strict: false }) as { userId: string };
  const { user: me } = useSession();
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
    <div className="mx-auto w-full max-w-5xl space-y-8 p-4 sm:p-6">
      {/* the page header pattern (flat, like the agent page): avatar, name, title, the presence chip, the actions */}
      <header data-page-header className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar name={u.name} src={u.avatarUrl} size="lg" />
          {/* phones: the name keeps its room, the chip and the actions wrap to the next row */}
          <div className="min-w-[min(12rem,60%)] flex-1">
            <h1 className="text-lg font-semibold break-words sm:text-xl">{u.name}</h1>
            {u.title && <p className="truncate text-sm text-muted">{u.title}</p>}
          </div>
          <PresenceBadge userId={u.id} />
          <PersonActions userId={u.id} onProfilePage size="md" />
        </div>
        {status && (
          <p className="rounded-xl bg-fill px-4 py-2.5 text-sm text-fg">
            <span className="sr-only">{t('statusPrefix')}</span>
            {status}
          </p>
        )}
      </header>

      <div className="grid gap-8 lg:grid-cols-2 lg:items-start">
        <ListSection title={t('info')}>
          <dl data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
            <Fact icon={<Mail />} label={t('email')}>
              <a href={`mailto:${u.email}`} className="text-accent-hover underline-offset-2 hover:underline dark:text-accent">
                {u.email}
              </a>
            </Fact>
            <Fact icon={<Building2 />} label={t('orgRole')}>
              {ORG_ROLE_LABEL[m.role]}
            </Fact>
            <Fact icon={<CalendarDays />} label={t('memberSince')}>
              {memberSince(m.joinedAt)}
            </Fact>
            <Fact icon={<Globe />} label={t('timezone')}>
              {u.timezone ? timeZoneLabel(u.timezone, now) : <span className="text-muted">{t('notSet')}</span>}
            </Fact>
            {local && (
              <Fact icon={<Clock />} label={t('localTime')}>
                <span className="tabular-nums">{local.time}</span>
                {local.diff && <span className="text-muted"> · {local.diff}</span>}
              </Fact>
            )}
          </dl>
        </ListSection>

        <ListSection title={isMe ? t('agents.mine') : t('agents.theirs')} description={owned.length && !isMe ? t('agents.theirsDescription') : undefined}>
          {agents.isLoading ? (
            <div className="grid h-24 place-items-center rounded-xl bg-fill">
              <Spinner className="size-5" />
            </div>
          ) : owned.length === 0 ? (
            <ListEmpty>{isMe ? t('agents.mineEmpty') : t('agents.theirsEmpty')}</ListEmpty>
          ) : (
            <ListGroup aria-label={isMe ? t('agents.mine') : t('agents.theirs')}>
              {owned.map((a) => (
                <ListRow
                  key={a.id}
                  to="/agents/$agentId"
                  params={{ agentId: a.id }}
                  leading={<Avatar name={a.name} src={a.avatar} slug={a.slug} kind="agent" size="sm" />}
                  title={a.name}
                  description={a.role || t('agent')}
                  meta={
                    a.disabledAt ? (
                      <Badge tone="danger">{t('disabled')}</Badge>
                    ) : (
                      <Badge dot={false}>
                        <span aria-hidden className="inline-flex">
                          <StatusDot status={a.status} className="size-1.5" pulse={false} />
                        </span>
                        {STATUS_LABEL[a.status]}
                      </Badge>
                    )
                  }
                />
              ))}
            </ListGroup>
          )}
        </ListSection>
      </div>
    </div>
  );
}
