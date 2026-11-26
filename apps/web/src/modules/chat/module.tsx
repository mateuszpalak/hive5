import { createRoute } from '@tanstack/react-router';
import { MessageSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { ChannelPage, ChatIndexPage } from './ChannelView';
import { ChatRealtime } from './ChatRealtime';
import { ChatDialogs } from './dialogs/ChatDialogs';
import { useChatBadge } from './hooks';
import { ChannelsSection, DirectMessagesSection } from './Sidebar';

function ChatBackground() {
  return (
    <>
      <ChatRealtime />
      <ChatDialogs />
    </>
  );
}

const validateChatSearch = (search: Record<string, unknown>): { thread?: string; message?: string } => ({
  ...(typeof search['thread'] === 'string' && search['thread'] ? { thread: search['thread'] } : {}),
  ...(typeof search['message'] === 'string' && search['message'] ? { message: search['message'] } : {}),
});

export default defineWebModule({
  id: 'chat',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/chat', component: ChatIndexPage }),
    createRoute({ getParentRoute: () => parent, path: '/chat/$channelId', component: ChannelPage, validateSearch: validateChatSearch }),
  ],
  navItems: [{ to: '/chat', label: 'Czat', icon: MessageSquare, order: 10, useBadge: useChatBadge }],
  sidebarSections: [
    { id: 'chat.channels', order: 10, component: ChannelsSection },
    { id: 'chat.dms', order: 20, component: DirectMessagesSection },
  ],
  Background: ChatBackground,
});
