// STUB — owned by the automations module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { Zap } from 'lucide-react';
import { ComingSoon, defineWebModule } from '@/shell';

export default defineWebModule({
  id: 'automations',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/automations', component: () => <ComingSoon title="Automatyzacje" description="Rutyny uruchamiane harmonogramem, webhookiem lub zdarzeniem." icon={<Zap />} /> }),
  ],
  navItems: [{ to: '/automations', label: 'Automatyzacje', icon: Zap, order: 40 }],
});
