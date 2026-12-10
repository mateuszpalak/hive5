import { ChevronDown, MoreHorizontal, Search, Users } from 'lucide-react';
import { ModuleSlot } from '@/shell';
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
  return (
    <div className="flex h-control-lg min-w-0 shrink items-center rounded-full transition-colors duration-150 has-[button:hover]:bg-hover">
      {grouped ? (
        <span className="flex shrink-0 items-center pl-1">
          <ChannelIcon channel={channel} me={me} size="xs" />
        </span>
      ) : peer ? (
        <ChatProfileLink target={peer} name={title} className="flex shrink-0 items-center rounded-full p-0.5 transition-[filter] hover:brightness-95 pointer-coarse:p-1.5">
          <ChannelIcon channel={channel} me={me} />
        </ChatProfileLink>
      ) : (
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-hover text-muted">
          <ChannelIcon channel={channel} me={me} size="xs" />
        </span>
      )}
      <button
        type="button"
        className="flex h-full min-w-0 items-center gap-2 rounded-full pr-2.5 pl-2 text-left"
        onClick={(e) => (peer ? showChatProfile(peer, e.currentTarget) : direct ? dialogs.setMembersOpen(true) : dialogs.setDetailsOpen(true))}
        title={peer ? chatComponentMessages.t('profileOf', { name: title }) : direct ? t('members') : channel.topic ? `${t('channelDetails')}: ${channel.topic}` : t('channelDetails')}
        aria-haspopup="dialog"
      >
        <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
        {peerStatus ? (
          <span className="flex shrink-0 text-xs text-muted max-sm:hidden">
            <StatusText status={peerStatus} until />
          </span>
        ) : (
          (channel.topic || agentPeer?.role) && <span className="max-w-60 min-w-0 truncate text-xs text-muted max-md:hidden">{channel.topic || agentPeer?.role}</span>
        )}
        {!peer && <ChevronDown className="size-3.5 shrink-0 text-subtle max-sm:hidden" aria-hidden />}
      </button>
    </div>
  );
}

export function ChannelHeader({ vm, dialogs }: { vm: ChannelViewModel; dialogs: ChannelDialogsState }) {
  const phone = usePhoneWidth();
  const { channel, direct, isMember, canWrite, agentPeer, peer } = vm;
  const hasMembersButton = !peer;
  const menuItems = headerMenuItems({
    phone,
    search: () => dialogs.setSearching(true),
    ...(direct ? {} : { openDetails: () => dialogs.setDetailsOpen(true) }),
    ...(hasMembersButton ? { members: () => dialogs.setMembersOpen(true) } : {}),
    ...(agentPeer && isMember ? { handoff: () => dialogs.setHandoff({ prompt: '', agentId: agentPeer.id }) } : {}),
    ...(channel.kind === 'group_dm' && isMember ? { leave: () => dialogs.setLeavingDm(true) } : {}),
  });
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-2 sm:px-3 pointer-coarse:h-14" data-testid="chat-header">
      <div className="min-w-0 flex-1 basis-0 max-sm:hidden" aria-hidden />
      <HeaderTitle vm={vm} dialogs={dialogs} />
      <div className="flex flex-1 basis-0 items-center justify-end gap-0.5">
        {!direct && (
          <ModuleSlot
            name="channel.header"
            props={{ channelId: channel.id, channelName: channel.name, canWrite: canWrite && isMember, archived: Boolean(channel.archivedAt), projectId: channel.projectId }}
          />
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
    </header>
  );
}
