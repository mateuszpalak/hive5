import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, MessageSquare, Search, UserPlus, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { InviteDialog, ORG_ROLE_LABEL, compareText, useOnlineUsers, useOrgMembers, useServerCapability, useSession, type ProfileTarget } from '@/shell';
import { Avatar, Button, EmptyState, FullPageSpinner, ListEmpty, PageHeader, SectionToolbar, STATUS_LABEL, cn } from '@/ui';
import { ChatProfileDialog } from '../components/ChatProfileDialog';
import { useOpenDm } from '../dm';
import { useChannels, useDirectory } from '../hooks';
import { showChatProfile, useChatProfile } from '../profile-panel';
import { agentRows, existingDm, groupRows, personRows, type PeopleRow } from './people';
import { chatPeopleMessages } from './messages';

const { t } = chatPeopleMessages;

/**
 * The rows are a grouped list (D69, `ListGroup`'s look): the row button carries `aria-current` for
 * the open profile, so the row markup stays local instead of `ListRow`.
 */
/** the profile dialog's reset key on this page (a channel id elsewhere) */
const PANEL_KEY = 'people';

/**
 * /chat/people (PLQ-498): everyone in the organization, people and agents, with presence. A row
 * opens the profile dialog (as a name in chat does, PLQ-463, D61); "Message" opens or
 * creates the DM. Data: the org member list and the chat directory, which every member already sees.
 */
export function PeoplePage() {
  const { org, user, hasRole } = useSession();
  const members = useOrgMembers();
  const directory = useDirectory();
  const online = useOnlineUsers();
  const [query, setQuery] = useState('');
  const [inviting, setInviting] = useState(false);
  // an older server has no invites: hidden only when it says so (as in Settings → Members)
  const invitesSupported = useServerCapability('org-invites') !== false;
  const canInvite = hasRole('admin') && invitesSupported;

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
        description={((members.error ?? directory.error) as Error | null)?.message}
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
      <div className="mx-auto max-w-3xl space-y-6 px-4 sm:px-6">
        {(shown.people.length > 0 || !searching) && (
          <Group title={t('people')} count={all.people.length ? t('peopleCount', { count: shown.people.length }) : null}>
            {all.people.length === 0 ? (
              <ListEmpty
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
            {all.agents.length === 0 ? <ListEmpty>{t('noAgents')}</ListEmpty> : <RowList rows={shown.agents} />}
          </Group>
        )}
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="narrow"
        title={t('title')}
        description={t('description', { org: org.name })}
        actions={
          canInvite &&
          !loading &&
          all.people.length > 0 && (
            <Button variant="outline" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              <span className="max-sm:sr-only">{t('invite')}</span>
            </Button>
          )
        }
      />
      <SectionToolbar width="narrow" search={{ value: query, onChange: setQuery, placeholder: t('searchPlaceholder'), label: t('searchLabel'), hint: t('search') }} />
      <div className="min-h-0 flex-1 overflow-y-auto py-4">{body}</div>
      <ChatProfileDialog resetKey={PANEL_KEY} />
      {canInvite && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: string | null; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 flex items-baseline gap-2 text-xs font-medium text-muted">
        {title}
        {count && <span className="font-normal text-subtle">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

function RowList({ rows }: { rows: readonly PeopleRow[] }) {
  return (
    <ul role="list" className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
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
    <li className={cn('flex items-center gap-2 pr-3 transition-colors duration-(--motion-exit) motion-reduce:transition-none', current ? 'bg-selected' : 'hover:bg-hover')}>
      <button
        type="button"
        aria-label={t('profileOf', { name: row.name })}
        {...(current ? { 'aria-current': 'true' as const } : {})}
        data-profile-trigger=""
        onClick={(e) => {
          showChatProfile(target, e.currentTarget);
        }}
        className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-4 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <Avatar name={row.name} src={row.avatar} {...(row.kind === 'agent' ? { slug: row.slug, kind: 'agent' as const } : {})} size="md" status={status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-fg">{row.name}</span>
          <span className="block truncate text-xs text-muted">{secondary}</span>
        </span>
        <span className="hidden shrink-0 text-xs text-muted sm:inline">{STATUS_LABEL[status]}</span>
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
