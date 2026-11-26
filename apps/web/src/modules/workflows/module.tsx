// STUB — owned by the workflows module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { Workflow } from 'lucide-react';
import { ComingSoon, defineWebModule } from '@/shell';

export default defineWebModule({
  id: 'workflows',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/workflows', component: () => <ComingSoon title="Workflow" description="Procesy z bramkami akceptacji i podglądem live." icon={<Workflow />} /> }),
  ],
  navItems: [{ to: '/workflows', label: 'Workflow', icon: Workflow, order: 30 }],
});
