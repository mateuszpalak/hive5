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
import { ActivityHeartbeat, ChatShortcuts, chatPaletteSources, useChatChannels, useChatDirectory } from './palette';
import { ChannelsSection, DirectMessagesSection, PeopleSection, PinnedAgentsBlock, UnreadSection, useChatSidebarCounts } from './Sidebar';

const { t } = chatMessages;

function ChatBackground() {
  return (
    <>
      <ChatRealtime />
      <ChatDialogs />
      <ChoiceNoticeWatcher />
      {/* PLQ-635: Alt+↑/↓ and Esc on conversations, and the activity heartbeat, moved from the shell */}
      <ChatShortcuts />
      <ActivityHeartbeat />
    </>
  );
}

const validateChatSearch = (search: Record<string, unknown>): { c?: string; thread?: string; message?: string } => ({
  // PLQ-407: tab of a private conversation
  ...(typeof search['c'] === 'string' && search['c'] ? { c: search['c'] } : {}),
  ...(typeof search['thread'] === 'string' && search['thread'] ? { thread: search['thread'] } : {}),
  ...(typeof search['message'] === 'string' && search['message'] ? { message: search['message'] } : {}),
});

export default defineWebModule({
  id: 'chat',
  // PLQ-635: channels, DMs, agents and messages in the ⌘K palette; my conversations and the directory for other modules
  paletteSources: chatPaletteSources,
  provides: { useChatChannels, useChatDirectory },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/chat', component: ChatIndexPage }),
    // v3 (PLAN §15.1 p.2): static segment, wins over /chat/$channelId
    createRoute({ getParentRoute: () => parent, path: '/chat/reminders', component: RemindersPage }),
    // PLQ-498: everyone in the org (people and agents), also static
    createRoute({ getParentRoute: () => parent, path: '/chat/people', component: PeoplePage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/$channelId', component: ChannelPage, validateSearch: validateChatSearch }),
  ],
  // desktop: the Chat section sidebar holds People / Unread / Channels / Messages (+ the filter switch)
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
    },
  ],
  sidebarSections: [
    // D71: pinned agents (or my recent agents) as mascot tiles at the top, like a chat app's pinned bots
    { id: 'chat.pinned', nav: '/chat', order: 0, component: PinnedAgentsBlock, filters: ['all', 'dm', 'agents'] },
    // PLQ-498: "People" above the lists, so a teammate you have never written to is one click away
    { id: 'chat.people', nav: '/chat', order: 1, component: PeopleSection, filters: ['all', 'dm', 'agents'] },
    // the sidebar filter switch: "Unread" narrows to each filter itself (and is the whole list under Unread / Mentions)
    { id: 'chat.unread', nav: '/chat', order: 5, component: UnreadSection, filters: ['all', 'unread', 'mentions', 'dm', 'agents'] },
    { id: 'chat.channels', nav: '/chat', order: 10, component: ChannelsSection },
    { id: 'chat.dms', nav: '/chat', order: 20, component: DirectMessagesSection, filters: ['all', 'dm', 'agents'] },
  ],
  useSidebarCounts: useChatSidebarCounts,
  settingsCards: [
    { id: 'chat.notifications', slot: 'notifications', order: 10, component: NotificationSettingsCard },
    // W5: layout, text size, density and wallpaper of the chat (Settings → Appearance)
    { id: 'chat.appearance', slot: 'appearance', order: 10, component: ChatAppearanceCard },
    // PLQ-432: tokens for `hive ask` (Settings → API tokens)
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
  // idea U4: faces, quick replies and choice cards in the Notice Island
  slots: {
    'notice.avatar': [{ id: 'chat.author', order: 10, component: ChatNoticeAvatar }],
    'notice.actions': [{ id: 'chat.reply', order: 10, component: ChatNoticeActions }],
    // PLQ-432: choice cards and decision requests answered in the Inbox / on the Dashboard
    'dashboard.decision': [{ id: 'chat.choice', order: 10, component: ChoiceDecisionSlot }],
  },
  Background: ChatBackground,
});
