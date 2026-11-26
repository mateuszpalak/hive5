// STUB — owned by the chat module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { MessageSquare } from 'lucide-react';
import { ComingSoon, defineWebModule, SidebarHeading } from '@/shell';

function ChannelsSection() {
  return (
    <div>
      <SidebarHeading>Kanały</SidebarHeading>
      <p className="px-2 text-sm text-sidebar-muted">Brak kanałów</p>
    </div>
  );
}

function DirectMessagesSection() {
  return (
    <div>
      <SidebarHeading>Wiadomości</SidebarHeading>
      <p className="px-2 text-sm text-sidebar-muted">Brak rozmów</p>
    </div>
  );
}

export default defineWebModule({
  id: 'chat',
  routes: (parent) => [
    createRoute({
      getParentRoute: () => parent,
      path: '/chat',
      component: () => <ComingSoon title="Czat" description="Kanały, wiadomości prywatne, wątki i rozmowy z agentami." icon={<MessageSquare />} />,
    }),
  ],
  navItems: [{ to: '/chat', label: 'Czat', icon: MessageSquare, order: 10 }],
  sidebarSections: [
    { id: 'chat.channels', order: 10, component: ChannelsSection },
    { id: 'chat.dms', order: 20, component: DirectMessagesSection },
  ],
});
