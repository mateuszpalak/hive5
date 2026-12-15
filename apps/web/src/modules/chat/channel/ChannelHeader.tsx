import { ChevronDown, MoreHorizontal, Search, Users } from 'lucide-react';
import { ModuleSlot, TopBarActions, TopBarStatus, useBreadcrumbTail } from '@/shell';
import { Button, Menu, StatusText } from '@/ui';
import { ChatProfileLink } from '../components/ProfileLink';
import { NotificationMenu } from '../components/NotificationMenu';
import { chatComponentMessages } from '../components/messages';
import { headerMenuItems, usePhoneWidth } from '../header-menu';
import { showChatProfile } from '../profile-panel';
import { chatViewMessages } from '../view.messages';
import { ChannelIcon } from './ChannelIcon';
import type { ChannelViewModel } from './channel-view-model';
import type { ChannelDialogsState } from './use-channel-ui';

const { t } = chatViewMessages;

function HeaderTitle({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const { channel, me, peer, grouped, direct, title, peerStatus, agentPeer } = vm;
  const detail = peerStatus ? <StatusText status={peerStatus} until /> : channel.topic || agentPeer?.role || null;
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
      <button
        type="button"
        className="flex min-w-0 items-center gap-2 rounded-sm text-left max-md:flex-col max-md:items-start max-md:gap-0"
        onClick={(e) => (peer ? showChatProfile(peer, e.currentTarget) : direct ? dialogs.setMembersOpen(true) : dialogs.setDetailsOpen(true))}
        title={peer ? chatComponentMessages.t('profileOf', { name: title }) : direct ? t('members') : channel.topic ? `${t('channelDetails')}: ${channel.topic}` : t('channelDetails')}
        aria-haspopup="dialog"
      >
        <h1 className="flex max-w-full min-w-0 items-center gap-1 text-sm font-medium text-ink">
          <span className="truncate">{title}</span>
          {!peer && <ChevronDown className="size-3.5 shrink-0 text-subtle" aria-hidden />}
        </h1>
        {detail && <span className="flex max-w-60 min-w-0 truncate text-small text-muted max-md:max-w-full">{detail}</span>}
      </button>
    </div>
  );
}

export function ChannelHeader({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const phone = usePhoneWidth();
  const { channel, direct, isMember, canWrite, agentPeer, peer } = vm;
  const hasMembersButton = !peer;
  useBreadcrumbTail();
  const handoff = agentPeer && isMember ? () => dialogs.setHandoff({ prompt: '', agentId: agentPeer.id }) : null;
  const menuItems = headerMenuItems({
    phone,
    search: () => dialogs.setSearching(true),
    ...(direct ? {} : { openDetails: () => dialogs.setDetailsOpen(true) }),
    ...(hasMembersButton ? { members: () => dialogs.setMembersOpen(true) } : {}),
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
      {handoff && (
        <Button variant="secondary" size="md" className="mr-1.5 max-sm:hidden" onClick={handoff} data-testid="chat-handoff">
          {t('handoff')}
        </Button>
      )}
      {isMember && <NotificationMenu channel={channel} />}
      {hasMembersButton && (
        <Button
          variant="ghost"
          size="md"
          className="gap-1 px-1.5 text-muted tabular-nums max-sm:hidden"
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
      <header className="flex min-h-topbar shrink-0 items-center gap-3 border-b border-line py-1.5 pr-2 pl-4 md:hidden" data-testid="chat-header">
        <HeaderTitle vm={vm} dialogs={dialogs} />
        {actions}
      </header>
    </>
  );
}
