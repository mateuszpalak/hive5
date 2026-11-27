import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { BellRing, Hash, Lock, Plus, Search, Users } from 'lucide-react';
import { moduleMenuItems, SidebarAddButton, SidebarHeading, SidebarItem, usePresence, useSession } from '@/shell';
import { Avatar, Button, CountBadge, Menu, cn } from '@/ui';
import { channelTitle, dmPeer, isDirect, sortChannels, sortDirect } from './format';
import { useChannels, useDirectory, useLookup } from './hooks';
import { useReminderSummary } from './reminders/hooks';
import { openChatDialog } from './store';
import type { ChannelSummary } from './types';

function useActiveChannelId(): string | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const m = /^\/chat\/([0-9a-f-]{36})/i.exec(pathname);
  return m?.[1] ?? null;
}

function Label({ text, unread }: { text: string; unread: boolean }) {
  return <span className={cn(unread && 'font-semibold text-white')}>{text}</span>;
}

export function ChannelsSection() {
  const { project } = useSession();
  const { data, isLoading } = useChannels();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const reminders = useReminderSummary().data;
  const onReminders = useRouterState({ select: (s) => s.location.pathname === '/chat/reminders' });
  const channels = useMemo(
    () => sortChannels((data ?? []).filter((c) => !isDirect(c) && (!project || !c.projectId || c.projectId === project.id))),
    [data, project],
  );
  return (
    <div>
      <SidebarHeading
        action={
          <Menu
            align="end"
            items={[
              { label: 'Utwórz kanał', icon: <Hash />, onSelect: () => openChatDialog('create-channel') },
              ...moduleMenuItems('channel.create').map((it) => ({ label: it.label, icon: it.icon ? <it.icon /> : undefined, onSelect: () => void navigate({ to: it.to }) })),
              { label: 'Przeglądaj kanały', icon: <Search />, onSelect: () => openChatDialog('browse-channels') },
            ]}
            trigger={(p) => (
              <Button {...p} variant="ghost" size="icon-sm" aria-label="Dodaj kanał" title="Dodaj kanał" className="size-6 text-sidebar-muted hover:bg-sidebar-hover hover:text-white">
                <Plus className="size-3.5" />
              </Button>
            )}
          />
        }
      >
        Kanały
      </SidebarHeading>
      <div className="space-y-px">
        {isLoading && <p className="px-2 py-1 text-sm text-sidebar-muted">Wczytywanie…</p>}
        {channels.map((c) => (
          <SidebarItem
            key={c.id}
            active={c.id === active}
            icon={c.kind === 'private' ? <Lock /> : <Hash />}
            label={<Label text={c.name} unread={c.unread > 0 && c.id !== active} />}
            muted={c.unread === 0 && c.id !== active}
            trailing={c.id !== active ? <CountBadge count={c.mentions} /> : undefined}
            onClick={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
          />
        ))}
        <SidebarItem icon={<Search />} label="Przeglądaj kanały" muted onClick={() => openChatDialog('browse-channels')} />
        <SidebarItem
          active={onReminders}
          icon={<BellRing />}
          label={<Label text="Przypomnienia" unread={(reminders?.due ?? 0) > 0 && !onReminders} />}
          muted={!reminders?.due && !onReminders}
          trailing={!onReminders ? <CountBadge count={reminders?.due ?? 0} /> : undefined}
          onClick={() => void navigate({ to: '/chat/reminders' })}
        />
      </div>
    </div>
  );
}

function DmIcon({ channel, me }: { channel: ChannelSummary; me: string }) {
  const { data } = useDirectory();
  const peer = dmPeer(channel, me);
  const presence = usePresence(peer?.kind === 'user' ? peer.id : null);
  if (!peer) return <Users />;
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? 'Agent'} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="xs" />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size="xs" status={presence} />;
}

export function DirectMessagesSection() {
  const { user } = useSession();
  const { data } = useChannels();
  const lookup = useLookup();
  const navigate = useNavigate();
  const active = useActiveChannelId();
  const dms = useMemo(() => sortDirect((data ?? []).filter(isDirect)), [data]);
  return (
    <div>
      <SidebarHeading action={<SidebarAddButton label="Nowa wiadomość" onClick={() => openChatDialog('new-dm')} />}>Wiadomości</SidebarHeading>
      <div className="space-y-px">
        {dms.length === 0 && (
          <button type="button" onClick={() => openChatDialog('new-dm')} className="px-2 py-1 text-left text-sm text-sidebar-muted hover:text-sidebar-fg">
            Napisz do kogoś lub do agenta…
          </button>
        )}
        {dms.map((c) => {
          const count = c.id === active ? 0 : Math.max(c.unread, c.mentions);
          return (
            <SidebarItem
              key={c.id}
              active={c.id === active}
              icon={<DmIcon channel={c} me={user.id} />}
              label={<Label text={channelTitle(c, user.id, lookup)} unread={count > 0} />}
              muted={count === 0 && c.id !== active}
              trailing={<CountBadge count={count} />}
              onClick={() => void navigate({ to: '/chat/$channelId', params: { channelId: c.id } })}
            />
          );
        })}
      </div>
    </div>
  );
}
