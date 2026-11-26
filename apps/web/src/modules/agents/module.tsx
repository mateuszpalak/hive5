// STUB — owned by the agents module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { Bot, Sparkles } from 'lucide-react';
import { ComingSoon, defineWebModule, SidebarHeading } from '@/shell';

function AgentsSection() {
  return (
    <div>
      <SidebarHeading>Agenci</SidebarHeading>
      <p className="px-2 text-sm text-sidebar-muted">Brak agentów</p>
    </div>
  );
}

function AiAccountsPanel() {
  return <p className="text-sm text-muted">Połącz konto Claude, aby agenci mogli działać w Twoim imieniu (wkrótce).</p>;
}

export default defineWebModule({
  id: 'agents',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/agents', component: () => <ComingSoon title="Agenci" icon={<Bot />} /> }),
  ],
  sidebarSections: [{ id: 'agents.list', order: 30, component: AgentsSection }],
  settingsPanels: [{ id: 'ai-accounts', label: 'Konta AI', icon: Sparkles, order: 10, component: AiAccountsPanel }],
});
