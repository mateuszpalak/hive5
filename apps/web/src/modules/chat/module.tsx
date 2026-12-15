import { createRoute } from '@tanstack/react-router';
import { BellRing, Hash, MessageSquare, Search } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { chatMessages } from './messages';
import { ChannelPage, ChatIndexPage } from './ChannelView';
import { ChatRealtime } from './ChatRealtime';
import { NotificationSettingsCard } from './components/NotificationSettingsCard';
import { ChatAppearanceCard } from './appearance/ChatAppearanceCard';
import { openChatDialog } from './store';
import { RemindersPage } from './reminders/RemindersPage';
import { PeoplePage } from './people/PeoplePage';
import { ChatDialogs } from './dialogs/ChatDialogs';
import { ChatNoticeActions, ChatNoticeAvatar, ChoiceDecisionSlot, ChoiceNoticeWatcher } from './notice';
import { DecisionTokensCard } from './decisions/DecisionTokensCard';
import { useChatBadge } from './hooks';
import { chatApi } from './api';
import { ActivityHeartbeat, ChatShortcuts, chatPaletteSources, useChatChannels, useChatDirectory } from './palette';
import { ChannelsSection, DirectMessagesSection, PinnedAgentsBlock, UnreadSection, useChatSidebarCounts } from './Sidebar';
import { HomeChannelsSection, HomeRemindersBlock } from './home-blocks';
import { NewMessageAction } from './panel-action';
import { useChatViews } from './views';

const { t } = chatMessages;

function ChatBackground() {
  return (
    <>
      <ChatRealtime />
      <ChatDialogs />
      <ChoiceNoticeWatcher />
      <ChatShortcuts />
      <ActivityHeartbeat />
    </>
  );
}

const validateChatSearch = (search: Record<string, unknown>): { c?: string; thread?: string; message?: string } => ({
  ...(typeof search['c'] === 'string' && search['c'] ? { c: search['c'] } : {}),
  ...(typeof search['thread'] === 'string' && search['thread'] ? { thread: search['thread'] } : {}),
  ...(typeof search['message'] === 'string' && search['message'] ? { message: search['message'] } : {}),
});

export default defineWebModule({
  id: 'chat',
  paletteSources: chatPaletteSources,
  provides: { useChatChannels, useChatDirectory, startDm: chatApi.openDm },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/chat', component: ChatIndexPage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/reminders', component: RemindersPage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/people', component: PeoplePage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/$channelId', component: ChannelPage, validateSearch: validateChatSearch }),
  ],
  navItems: [
    {
      to: '/chat',
      get label() {
        return chatMessages.t('nav');
      },
      icon: MessageSquare,
      order: 10,
      useBadge: useChatBadge,
      match: ['/channels', '/canvas'],
      useViews: useChatViews,
      panelAction: NewMessageAction,
    },
  ],
  sidebarSections: [
    { id: 'chat.pinned', nav: '/chat', order: 0, component: PinnedAgentsBlock, filters: ['all', 'dm', 'agents'] },
    { id: 'chat.unread', nav: '/chat', order: 5, component: UnreadSection, filters: ['unread', 'mentions'] },
    { id: 'chat.channels', nav: '/chat', order: 10, component: ChannelsSection },
    { id: 'chat.dms', nav: '/chat', order: 20, component: DirectMessagesSection, filters: ['all', 'dm', 'agents'] },
    { id: 'chat.home.agents', nav: '/dashboard', order: 10, component: PinnedAgentsBlock },
    { id: 'chat.home.channels', nav: '/dashboard', order: 20, component: HomeChannelsSection },
    { id: 'chat.home.reminders', nav: '/dashboard', order: 30, component: HomeRemindersBlock },
  ],
  useSidebarCounts: useChatSidebarCounts,
  settingsCards: [
    { id: 'chat.notifications', slot: 'notifications', order: 10, component: NotificationSettingsCard },
    { id: 'chat.appearance', slot: 'appearance', order: 10, component: ChatAppearanceCard },
    { id: 'chat.decision-tokens', slot: 'tokens', order: 10, component: DecisionTokensCard },
  ],
  paletteCommands: [
    {
      id: 'chat.create-channel',
      get label() {
        return t('palette.createChannel');
      },
      get group() {
        return t('palette.group');
      },
      icon: Hash,
      get keywords() {
        return [t('palette.createChannelKeywords'), 'channel', 'kanał'];
      },
      run: () => openChatDialog('create-channel'),
    },
    {
      id: 'chat.browse-channels',
      get label() {
        return t('palette.browseChannels');
      },
      get group() {
        return t('palette.group');
      },
      icon: Search,
      get keywords() {
        return [t('palette.browseChannelsKeywords'), 'channels', 'kanały'];
      },
      run: () => openChatDialog('browse-channels'),
    },
    {
      id: 'chat.reminders',
      get label() {
        return t('palette.reminders');
      },
      get group() {
        return t('palette.group');
      },
      icon: BellRing,
      get keywords() {
        return [...t('palette.remindersKeywords').split(' '), 'reminders', 'przypomnienia'];
      },
      to: '/chat/reminders',
    },
  ],
  slots: {
    'notice.avatar': [{ id: 'chat.author', order: 10, component: ChatNoticeAvatar }],
    'notice.actions': [{ id: 'chat.reply', order: 10, component: ChatNoticeActions }],
    'dashboard.decision': [{ id: 'chat.choice', order: 10, component: ChoiceDecisionSlot }],
  },
  Background: ChatBackground,
});
