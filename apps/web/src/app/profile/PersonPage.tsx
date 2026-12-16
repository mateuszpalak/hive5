import type { ReactNode } from 'react';
import { useParams } from '@tanstack/react-router';
import { UserRoundX } from 'lucide-react';
import type { AgentStatus } from '@hive/contracts';
import { Avatar, Badge, BoxedListSections, EmptyState, ListEmpty, ListGroup, ListRow, ListSection, Spinner, STATUS_LABEL, type BadgeTone } from '@/ui';
import { useSession } from '../session';
import { useBreadcrumbTail } from '../shell/breadcrumb';
import { useOrgAgents } from '../module-provided';
import { useMemberProfile } from './api';
import { ORG_ROLE_LABEL, localTimeHint, memberSince, statusLine, timeZoneLabel } from './format';
import { PersonActions, PresenceBadge, useMinuteClock } from './parts';
import { profileMessages } from './messages';
import { optionalErrorMessage } from '@hive/contracts';

const AGENT_TONE: Record<AgentStatus, BadgeTone> = { working: 'working', blocked: 'waiting', done: 'success', idle: 'idle' };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-0.5 px-4 py-2.5">
      <dt className="min-w-0 flex-1 text-sm text-ink">{label}</dt>
      <dd className="max-w-full min-w-0 text-sm break-words text-ink sm:text-right">{children}</dd>
    </div>
  );
}

export function PersonPage() {
  const { userId } = useParams({ strict: false }) as { userId: string };
  const { user: me } = useSession();
  const q = useMemberProfile(userId);
  const agents = useOrgAgents();
  const now = useMinuteClock();
  const { t } = profileMessages.useT();
  useBreadcrumbTail({ label: t('crumbPeople'), to: '/chat/people' }, q.data?.user.name);

  if (q.isLoading)
    return (
      <div className="grid h-full place-items-center" role="status" aria-label={t('loading')}>
        <Spinner className="size-6" />
      </div>
    );
  const m = q.data;
  if (!m) return <EmptyState className="h-full" icon={<UserRoundX />} title={t('notFound')} description={optionalErrorMessage(q.error) ?? t('notFoundBody')} />;

  const u = m.user;
  const status = statusLine(u);
  const local = localTimeHint(u.timezone, undefined, now);
  const owned = (agents.data ?? []).filter((a) => (a.ownerId ?? a.authorId) === u.id && !a.archivedAt);
  const isMe = u.id === me.id;
  const agentsTitle = isMe ? t('agents.mine') : t('agents.theirs');

  return (
    <div className="mx-auto w-full max-w-220 space-y-5 px-4 py-5 sm:px-6 sm:py-8 lg:px-12">
      <header data-page-header className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Avatar name={u.name} src={u.avatarUrl} size="xl" />
        <div className="min-w-[min(12rem,60%)] flex-1">
          <h1 className="text-xl break-words sm:text-2xl">{u.name}</h1>
          {u.title && <p className="truncate text-sm text-muted">{u.title}</p>}
          <div className="mt-2 flex max-w-full flex-wrap gap-1.5">
            <PresenceBadge userId={u.id} />
            {status && (
              <Badge tone="tag" className="max-w-full">
                <span className="sr-only">{t('statusPrefix')}</span>
                <span className="truncate">{status}</span>
              </Badge>
            )}
          </div>
        </div>
        <PersonActions userId={u.id} onProfilePage size="lg" />
      </header>

      <BoxedListSections>
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          <ListSection title={t('info')}>
            <dl data-list-group className="divide-y divide-line">
              <Fact label={t('email')}>
                <a href={`mailto:${u.email}`} className="text-ink underline-offset-2 hover:underline">
                  {u.email}
                </a>
              </Fact>
              <Fact label={t('orgRole')}>{ORG_ROLE_LABEL[m.role]}</Fact>
              <Fact label={t('memberSince')}>{memberSince(m.joinedAt)}</Fact>
              <Fact label={t('timezone')}>{u.timezone ? timeZoneLabel(u.timezone, now) : <span className="text-muted">{t('notSet')}</span>}</Fact>
              {local && (
                <Fact label={t('localTime')}>
                  <span className="font-mono text-small">{local.time}</span>
                  {local.diff && <span className="text-muted"> · {local.diff}</span>}
                </Fact>
              )}
            </dl>
          </ListSection>

          <ListSection title={agentsTitle} description={owned.length && !isMe ? t('agents.theirsDescription') : undefined}>
            {agents.isLoading ? (
              <div className="grid h-24 place-items-center">
                <Spinner className="size-5" />
              </div>
            ) : owned.length === 0 ? (
              <ListEmpty>{isMe ? t('agents.mineEmpty') : t('agents.theirsEmpty')}</ListEmpty>
            ) : (
              <ListGroup aria-label={agentsTitle}>
                {owned.map((a) => (
                  <ListRow
                    key={a.id}
                    to="/agents/$agentId"
                    params={{ agentId: a.id }}
                    leading={<Avatar name={a.name} src={a.avatar} slug={a.slug} kind="agent" size="sm" />}
                    title={a.name}
                    description={a.role || t('agent')}
                    meta={a.disabledAt ? <span className="text-subtle">{t('disabled')}</span> : <Badge tone={AGENT_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>}
                  />
                ))}
              </ListGroup>
            )}
          </ListSection>
        </div>
      </BoxedListSections>
    </div>
  );
}
