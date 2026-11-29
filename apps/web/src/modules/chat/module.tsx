import { createRoute } from '@tanstack/react-router';
import { BellRing, Hash, MessageSquare, Search } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { ChannelPage, ChatIndexPage } from './ChannelView';
import { ChatRealtime } from './ChatRealtime';
import { NotificationSettingsCard } from './components/NotificationSettingsCard';
import { ChatAppearanceCard } from './appearance/ChatAppearanceCard';
import { openChatDialog } from './store';
import { RemindersPage } from './reminders/RemindersPage';
import { ChatDialogs } from './dialogs/ChatDialogs';
import { ChatNoticeActions, ChatNoticeAvatar, ChoiceDecisionSlot, ChoiceNoticeWatcher } from './notice';
import { DecisionTokensCard } from './decisions/DecisionTokensCard';
import { useChatBadge } from './hooks';
import { ChannelsSection, DirectMessagesSection, UnreadSection, useChatSidebarCounts } from './Sidebar';

function ChatBackground() {
  return (
    <>
      <ChatRealtime />
      <ChatDialogs />
      <ChoiceNoticeWatcher />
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
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/chat', component: ChatIndexPage }),
    // v3 (PLAN §15.1 p.2): static segment — wins over /chat/$channelId
    createRoute({ getParentRoute: () => parent, path: '/chat/reminders', component: RemindersPage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/$channelId', component: ChannelPage, validateSearch: validateChatSearch }),
  ],
  // desktop: the Czat section sidebar holds Nieprzeczytane / Kanały / Wiadomości (+ the filter switch)
  navItems: [{ to: '/chat', label: 'Czat', icon: MessageSquare, order: 10, useBadge: useChatBadge, match: ['/channels', '/canvas'] }],
  sidebarSections: [
    // the sidebar filter switch: „Nieprzeczytane” narrows to each filter itself (and is the whole list under Nieprzeczytane / Wzmianki)
    { id: 'chat.unread', nav: '/chat', order: 5, component: UnreadSection, filters: ['all', 'unread', 'mentions', 'dm', 'agents'] },
    { id: 'chat.channels', nav: '/chat', order: 10, component: ChannelsSection },
    { id: 'chat.dms', nav: '/chat', order: 20, component: DirectMessagesSection, filters: ['all', 'dm', 'agents'] },
  ],
  useSidebarCounts: useChatSidebarCounts,
  settingsCards: [
    { id: 'chat.notifications', slot: 'notifications', order: 10, component: NotificationSettingsCard },
    // W5: layout, text size, density and wallpaper of the chat (Ustawienia → Wygląd)
    { id: 'chat.appearance', slot: 'appearance', order: 10, component: ChatAppearanceCard },
    // PLQ-432: tokens for `hive ask` (Ustawienia → Tokeny API)
    { id: 'chat.decision-tokens', slot: 'tokens', order: 10, component: DecisionTokensCard },
  ],
  paletteCommands: [
    { id: 'chat.create-channel', label: 'Utwórz kanał', group: 'Czat', icon: Hash, keywords: ['nowy kanał', 'channel'], run: () => openChatDialog('create-channel') },
    { id: 'chat.browse-channels', label: 'Przeglądaj kanały', group: 'Czat', icon: Search, keywords: ['dołącz', 'channels'], run: () => openChatDialog('browse-channels') },
    { id: 'chat.reminders', label: 'Przypomnienia', group: 'Czat', icon: BellRing, keywords: ['przypomnij', 'reminders', 'później'], to: '/chat/reminders' },
  ],
  // idea U4: faces, quick replies and choice cards in the Notice Island
  slots: {
    'notice.avatar': [{ id: 'chat.author', order: 10, component: ChatNoticeAvatar }],
    'notice.actions': [{ id: 'chat.reply', order: 10, component: ChatNoticeActions }],
    // PLQ-432: choice cards and decision requests answered in Skrzynka / on Pulpit
    'dashboard.decision': [{ id: 'chat.choice', order: 10, component: ChoiceDecisionSlot }],
  },
  Background: ChatBackground,
});
