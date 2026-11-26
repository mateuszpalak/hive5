// STUB — owned by the marketplace module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { Store } from 'lucide-react';
import { ComingSoon, defineWebModule } from '@/shell';

export default defineWebModule({
  id: 'marketplace',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/marketplace', component: () => <ComingSoon title="Marketplace" description="Agenci, skille, aplikacje, workflow, automatyzacje i zasady do zainstalowania." icon={<Store />} /> }),
  ],
  navItems: [{ to: '/marketplace', label: 'Marketplace', icon: Store, order: 60 }],
});
