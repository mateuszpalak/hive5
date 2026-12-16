import { useNavigate, useRouter } from '@tanstack/react-router';
import { ChevronDown, ChevronLeft, MoreHorizontal, Search, Users } from 'lucide-react';
import { ModuleSlot, TopBarActions, TopBarStatus, useBreadcrumbTail, useOwnPhoneHeader } from '@/shell';
import { Button, Menu, StatusText } from '@/ui';
import { ChatProfileLink } from '../components/ProfileLink';
import { effectiveLevel, levelIcon, LEVEL_LABELS, useNotificationMenuItems } from '../components/NotificationMenu';
import { chatComponentMessages } from '../components/messages';
import { headerMenuItems, usePhoneWidth } from '../header-menu';
import { showChatProfile } from '../profile-panel';
import { chatViewMessages } from '../view.messages';
import { ChannelIcon } from './ChannelIcon';
import type { ChannelViewModel } from './channel-view-model';
import type { ChannelDialogsState } from './use-channel-ui';

const { t } = chatViewMessages;

function headerDetail({ channel, peerStatus, agentPeer }: ChannelViewModel) {
  return peerStatus ? <StatusText status={peerStatus} until /> : channel.topic || agentPeer?.role || null;
}

function openTitle(vm: ChannelViewModel, dialogs: ChannelDialogsState, el: HTMLElement) {
  if (vm.peer) showChatProfile(vm.peer, el);
  else if (vm.direct) dialogs.setMembersOpen(true);
  else dialogs.setDetailsOpen(true);
}

function titleHint({ peer, direct, title, channel }: ChannelViewModel): string {
  if (peer) return chatComponentMessages.t('profileOf', { name: title });
  if (direct) return t('members');
  return channel.topic ? `${t('channelDetails')}: ${channel.topic}` : t('channelDetails');
}

function HeaderTitle({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const { channel, me, peer, grouped, title } = vm;
  const detail = headerDetail(vm);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {peer ? (
        <ChatProfileLink target={peer} name={title} className="flex shrink-0 items-center rounded-sm transition-[filter] hover:brightness-95">
          <ChannelIcon channel={channel} me={me} />
        </ChatProfileLink>
      ) : grouped ? (
        <span className="flex shrink-0 items-center">
          <ChannelIcon channel={channel} me={me} size="xs" />
        </span>
      ) : (
        <span className="grid size-6.5 shrink-0 place-items-center rounded-sm bg-raised text-muted">
          <ChannelIcon channel={channel} me={me} size="xs" />
        </span>
      )}
      <button type="button" className="flex min-w-0 items-center gap-2 rounded-sm text-left" onClick={(e) => openTitle(vm, dialogs, e.currentTarget)} title={titleHint(vm)} aria-haspopup="dialog">
        <h1 className="flex max-w-full min-w-0 items-center gap-1 text-sm font-medium text-ink">
          <span className="truncate">{title}</span>
          {!peer && <ChevronDown className="size-3.5 shrink-0 text-subtle" aria-hidden />}
        </h1>
        {detail && <span className="flex max-w-60 min-w-0 truncate text-small text-muted">{detail}</span>}
      </button>
    </div>
  );
}

function PhoneBack() {
  const router = useRouter();
  const navigate = useNavigate();
  return (
    <Button variant="ghost" size="icon" aria-label={t('back')} title={t('back')} onClick={() => (router.history.canGoBack() ? router.history.back() : void navigate({ to: '/' }))} className="shrink-0">
      <ChevronLeft className="size-5" />
    </Button>
  );
}

function PhoneTitle({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const { channel, me, peer, grouped, title } = vm;
  const detail = headerDetail(vm);
  return (
    <button
      type="button"
      className="flex min-h-touch min-w-0 flex-1 items-center gap-2.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={(e) => openTitle(vm, dialogs, e.currentTarget)}
      title={titleHint(vm)}
      aria-haspopup="dialog"
    >
      {peer || grouped ? (
        <span className="flex shrink-0 items-center">
          <ChannelIcon channel={channel} me={me} size={grouped ? 'xs' : 'sm'} />
        </span>
      ) : (
        <span className="grid size-7.5 shrink-0 place-items-center rounded-md bg-raised text-muted">
          <ChannelIcon channel={channel} me={me} size="xs" />
        </span>
      )}
      <span className="min-w-0 flex-1 leading-tight">
        <h1 className="truncate text-[15px] font-semibold text-ink">{title}</h1>
        {detail && <span className="flex min-w-0 truncate text-small text-muted">{detail}</span>}
      </span>
    </button>
  );
}

export function ChannelHeader({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const phone = usePhoneWidth();
  const { channel, direct, isMember, canWrite, agentPeer, peer } = vm;
  const hasMembersButton = !peer;
  useBreadcrumbTail();
  useOwnPhoneHeader();
  const notifications = useNotificationMenuItems(channel);
  const notifyLabel = chatComponentMessages.t('notify.current', { level: LEVEL_LABELS[effectiveLevel(channel)] });
  const handoff = agentPeer && isMember ? () => dialogs.setHandoff({ prompt: '', agentId: agentPeer.id }) : null;
  const menuItems = headerMenuItems({
    phone,
    search: () => dialogs.setSearching(true),
    ...(direct ? {} : { openDetails: () => dialogs.setDetailsOpen(true) }),
    ...(handoff ? { handoff } : {}),
    ...(channel.kind === 'group_dm' && isMember ? { leave: () => dialogs.setLeavingDm(true) } : {}),
  });
  const actions = (
    <div className="flex shrink-0 items-center gap-0.5">
      {!direct && (
        <ModuleSlot
          name="channel.header"
          props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt), projectId: channel.projectId }}
        />
      )}
      {hasMembersButton && (
        <Button
          variant="ghost"
          size="md"
          className="gap-1 px-1.5 text-muted tabular-nums"
          aria-label={t('membersCount', { count: channel.memberCount })}
          title={t('members')}
          aria-haspopup="dialog"
          data-testid="chat-members"
          onClick={() => dialogs.setMembersOpen(true)}
        >
          <Users className="size-4" aria-hidden />
          <span className="text-xs">{channel.memberCount}</span>
        </Button>
      )}
      {isMember && (
        <Menu
          align="end"
          items={notifications}
          trigger={(p) => (
            <Button {...p} ref={p.ref as never} variant="ghost" size="icon" className="text-muted" aria-label={notifyLabel} title={notifyLabel} data-testid="chat-notifications">
              {levelIcon(effectiveLevel(channel))}
            </Button>
          )}
        />
      )}
      <Button variant="ghost" size="icon" className="text-muted max-sm:hidden" aria-label={t('search')} title={t('search')} onClick={() => dialogs.setSearching(true)}>
        <Search className="size-4" />
      </Button>
      {menuItems.length > 0 && (
        <Menu
          align="end"
          items={menuItems}
          trigger={(p) => (
            <Button {...p} ref={p.ref as never} variant="ghost" size="icon" className="text-muted" aria-label={t('more')} title={t('more')}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        />
      )}
    </div>
  );
  return (
    <>
      <TopBarStatus>
        <HeaderTitle vm={vm} dialogs={dialogs} />
      </TopBarStatus>
      <TopBarActions>{actions}</TopBarActions>
      <header className="titlebar-pad box-content flex h-14 shrink-0 items-center gap-1 border-b border-line bg-bg px-1.5 pt-[env(safe-area-inset-top)] md:hidden" data-testid="chat-header">
        <PhoneBack />
        <PhoneTitle vm={vm} dialogs={dialogs} />
        {actions}
      </header>
    </>
  );
}
