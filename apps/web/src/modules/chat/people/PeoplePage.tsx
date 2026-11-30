import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, MessageSquare, Search, UserPlus, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { InviteDialog, ORG_ROLE_LABEL, compareText, useOnlineUsers, useOrgMembers, useRightPanel, useServerCapability, useSession, type ProfileTarget } from '@/shell';
import { Avatar, Button, EmptyState, FullPageSpinner, Input, PageHeader, STATUS_LABEL, cn } from '@/ui';
import { ChatRightPanel } from '../components/ChatRightPanel';
import { useOpenDm } from '../dm';
import { useChannels, useDirectory } from '../hooks';
import { showChatProfile, useChatProfile } from '../profile-panel';
import { agentRows, existingDm, groupRows, personRows, type PeopleRow } from './people';
import { chatPeopleMessages } from './messages';

const { t } = chatPeopleMessages;

/** the right sidebar of this page shows only the clicked profile: its own reset key, like a channel id */
const PANEL_KEY = 'people';

/**
 * /chat/people (PLQ-498): everyone in the organization, people and agents, with presence. A row
 * opens the profile in the right sidebar (as a name in chat does, PLQ-463); "Message" opens or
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
      <EmptyState
        icon={<Search />}
        title={t('noMatches', { query: query.trim() })}
        description={t('noMatchesHint')}
        action={
          <Button variant="outline" onClick={() => setQuery('')}>
            {t('clearSearch')}
          </Button>
        }
      />
    );
  else
    body = (
      <div className="mx-auto max-w-3xl space-y-6">
        {(shown.people.length > 0 || !searching) && (
          <Group title={t('people')} count={all.people.length ? t('peopleCount', { count: shown.people.length }) : null}>
            {all.people.length === 0 ? (
              <EmptyState
                size="sm"
                icon={<Users />}
                title={t('alone.title')}
                description={canInvite ? t('alone.admin') : t('alone.member')}
                action={
                  canInvite && (
                    <Button variant="primary" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
                      {t('invite')}
                    </Button>
                  )
                }
              />
            ) : (
              <RowList rows={shown.people} />
            )}
          </Group>
        )}
        {(shown.agents.length > 0 || !searching) && (
          <Group title={t('agents')} count={all.agents.length ? t('agentsCount', { count: shown.agents.length }) : null}>
            {all.agents.length === 0 ? <p className="px-4 py-3 text-sm text-muted">{t('noAgents')}</p> : <RowList rows={shown.agents} />}
          </Group>
        )}
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader
        icon={<Users />}
        title={t('title')}
        description={t('description', { org: org.name })}
        actions={
          canInvite &&
          !loading &&
          all.people.length > 0 && (
            <Button variant="outline" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              <span className="max-sm:sr-only">{t('invite')}</span>
            </Button>
          )
        }
      />
      <div className="border-b border-border px-4 py-3 sm:px-6">
        <div className="relative mx-auto max-w-3xl">
          <Search className="pointer-events-none absolute top-3 left-2.5 size-4 text-subtle" aria-hidden />
          <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('search')} aria-label={t('search')} className="pl-8" autoComplete="off" />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">{body}</div>
      <ChatRightPanel channelId={PANEL_KEY} />
      {canInvite && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: string | null; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 flex items-baseline gap-2 px-1 text-sm font-semibold">
        {title}
        {count && <span className="text-xs font-normal text-muted">{count}</span>}
      </h2>
      <div className="overflow-hidden rounded-xl border border-border bg-surface">{children}</div>
    </section>
  );
}

function RowList({ rows }: { rows: readonly PeopleRow[] }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <PeopleRowItem key={`${r.kind}:${r.id}`} row={r} />
      ))}
    </ul>
  );
}

function PeopleRowItem({ row }: { row: PeopleRow }) {
  const panel = useRightPanel();
  const shown = useChatProfile();
  const target: ProfileTarget = { kind: row.kind, id: row.id };
  const current = shown?.target.kind === row.kind && shown.target.id === row.id;
  const status = row.kind === 'user' ? row.presence : row.status;
  const secondary = row.kind === 'user' ? row.title || ORG_ROLE_LABEL[row.role] : [`@${row.slug}`, row.title].filter(Boolean).join(' · ');
  return (
    <li className={cn('flex items-center gap-2 pr-3 transition-colors', current ? 'bg-surface-2' : 'hover:bg-surface-2/60')}>
      <button
        type="button"
        aria-label={t('profileOf', { name: row.name })}
        {...(current ? { 'aria-current': 'true' as const } : {})}
        data-profile-trigger=""
        onClick={(e) => {
          showChatProfile(target, e.currentTarget);
          panel.setOpen(true);
        }}
        className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-3 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
      variant="outline"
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
