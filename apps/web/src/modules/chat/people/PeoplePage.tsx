import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, MessageSquare, Search, UserPlus, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { InviteDialog, ORG_ROLE_LABEL, compareText, useMediaQuery, useOnlineUsers, useOrgMembers, useServerCapability, useSession, type ProfileTarget } from '@/shell';
import { Avatar, Button, EmptyState, FullPageSpinner, ListEmpty, PageHeader, SectionToolbar, STATUS_LABEL, cn } from '@/ui';
import { ChatProfileDialog } from '../components/ChatProfileDialog';
import { useOpenDm } from '../dm';
import { useChannels, useDirectory } from '../hooks';
import { closeChatProfile, showChatProfile, useChatProfile } from '../profile-panel';
import { agentRows, existingDm, groupRows, personRows, type PeopleRow } from './people';
import { chatPeopleMessages } from './messages';
import { ProfileAside } from './ProfileAside';
import { optionalErrorMessage } from '@hive/contracts';

const { t } = chatPeopleMessages;

const PANEL_KEY = 'people';
const WIDE = '(min-width: 1280px)';

export function PeoplePage() {
  const { org, user, hasRole } = useSession();
  const members = useOrgMembers();
  const directory = useDirectory();
  const online = useOnlineUsers();
  const [query, setQuery] = useState('');
  const [inviting, setInviting] = useState(false);
  const invitesSupported = useServerCapability('org-invites') !== false;
  const canInvite = hasRole('admin') && invitesSupported;
  const wide = useMediaQuery(WIDE);
  useEffect(() => () => closeChatProfile(), []);

  const all = useMemo(
    () => ({
      people: personRows(members.data?.members ?? [], user.id, (id) => online.get(id) ?? 'offline'),
      agents: agentRows(directory.data?.agents ?? []),
    }),
    [members.data, directory.data, online, user.id],
  );
  const shown = useMemo(() => groupRows(all.people, all.agents, query, compareText), [all, query]);
  const searching = query.trim() !== '';
  const loading = members.isLoading || directory.isLoading;
  const failed = members.isError || directory.isError;

  let body: ReactNode;
  if (loading) body = <FullPageSpinner />;
  else if (failed)
    body = (
      <EmptyState
        icon={<AlertCircle />}
        title={t('loadFailed')}
        description={optionalErrorMessage(members.error ?? directory.error)}
        action={
          <Button
            variant="outline"
            onClick={() => {
              void members.refetch();
              void directory.refetch();
            }}
          >
            {t('retry')}
          </Button>
        }
      />
    );
  else if (searching && shown.people.length === 0 && shown.agents.length === 0)
    body = (
      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <ListEmpty
          icon={<Search />}
          action={
            <Button variant="outline" onClick={() => setQuery('')}>
              {t('clearSearch')}
            </Button>
          }
        >
          {t('noMatches', { query: query.trim() })}
        </ListEmpty>
      </div>
    );
  else
    body = (
      <div className="mx-auto max-w-3xl space-y-7 px-4 sm:px-6">
        {(shown.people.length > 0 || !searching) && (
          <Group title={t('people')} count={all.people.length ? t('peopleCount', { count: shown.people.length }) : null}>
            {all.people.length === 0 ? (
              <ListEmpty
                className="mt-3"
                icon={<Users />}
                action={
                  canInvite && (
                    <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
                      {t('invite')}
                    </Button>
                  )
                }
              >
                {canInvite ? t('alone.admin') : t('alone.member')}
              </ListEmpty>
            ) : (
              <RowList rows={shown.people} />
            )}
          </Group>
        )}
        {(shown.agents.length > 0 || !searching) && (
          <Group title={t('agents')} count={all.agents.length ? t('agentsCount', { count: shown.agents.length }) : null}>
            {all.agents.length === 0 ? <ListEmpty className="mt-3">{t('noAgents')}</ListEmpty> : <RowList rows={shown.agents} />}
          </Group>
        )}
      </div>
    );

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          width="narrow"
          title={t('title')}
          description={t('description', { org: org.name })}
          actions={
            canInvite &&
            !loading &&
            all.people.length > 0 && (
              <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
                <span className="max-sm:sr-only">{t('invite')}</span>
              </Button>
            )
          }
        />
        <SectionToolbar
          width="narrow"
          search={{ value: query, onChange: setQuery, placeholder: t('searchPlaceholder'), label: t('searchLabel'), hint: t('search') }}
          filters={<span className="hidden text-small text-subtle sm:inline">{t('search')}</span>}
        />
        <div className="min-h-0 flex-1 overflow-y-auto pt-2 pb-6">{body}</div>
      </div>
      {wide ? <ProfileAside /> : <ChatProfileDialog resetKey={PANEL_KEY} />}
      {canInvite && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: string | null; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex items-center gap-2 border-b border-line pb-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{title}</h2>
        {count && <span className="shrink-0 text-xs text-subtle">{count}</span>}
      </div>
      {children}
    </section>
  );
}

function RowList({ rows }: { rows: readonly PeopleRow[] }) {
  return (
    <ul role="list">
      {rows.map((r) => (
        <PeopleRowItem key={`${r.kind}:${r.id}`} row={r} />
      ))}
    </ul>
  );
}

function PeopleRowItem({ row }: { row: PeopleRow }) {
  const shown = useChatProfile();
  const target: ProfileTarget = { kind: row.kind, id: row.id };
  const current = shown?.target.kind === row.kind && shown.target.id === row.id;
  const status = row.kind === 'user' ? row.presence : row.status;
  const secondary = row.kind === 'user' ? row.title || ORG_ROLE_LABEL[row.role] : [`@${row.slug}`, row.title].filter(Boolean).join(' · ');
  return (
    <li className={cn('flex items-center gap-2 border-b border-line pr-1 transition-colors duration-(--motion-exit) motion-reduce:transition-none', current ? 'bg-selected' : 'hover:bg-selected')}>
      <button
        type="button"
        aria-label={t('profileOf', { name: row.name })}
        {...(current ? { 'aria-current': 'true' as const } : {})}
        data-profile-trigger=""
        onClick={(e) => {
          showChatProfile(target, e.currentTarget);
        }}
        className="flex min-h-13 min-w-0 flex-1 items-center gap-3 rounded-sm py-2 pl-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <Avatar name={row.name} src={row.avatar} {...(row.kind === 'agent' ? { slug: row.slug, kind: 'agent' as const } : {})} size="md" status={status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink">{row.name}</span>
          <span className="block truncate text-small text-muted">{secondary}</span>
        </span>
        <span className={cn('shrink-0 truncate text-small sm:inline sm:w-30', status === 'blocked' ? 'text-on-waiting' : 'hidden text-muted')}>{STATUS_LABEL[status]}</span>
      </button>
      <MessageButton target={target} name={row.name} />
    </li>
  );
}

function MessageButton({ target, name }: { target: { kind: 'user' | 'agent'; id: Id }; name: string }) {
  const { user } = useSession();
  const channels = useChannels();
  const navigate = useNavigate();
  const open = useOpenDm();
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={<MessageSquare className="size-4" />}
      aria-label={t('messageTo', { name })}
      title={t('messageTo', { name })}
      loading={open.isPending}
      onClick={() => {
        const dm = existingDm(channels.data, user.id, target);
        if (dm) void navigate({ to: '/chat/$channelId', params: { channelId: dm.id } });
        else open.mutate([target]);
      }}
    >
      <span className="max-sm:sr-only">{t('message')}</span>
    </Button>
  );
}
