// STUB — owned by the tasks module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { ComingSoon, defineWebModule } from '@/shell';

export default defineWebModule({
  id: 'tasks',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/tasks', component: () => <ComingSoon title="Zadania" description="Tablica kanban zadań projektu, przypisania do ludzi i agentów, synchronizacja z Linear." icon={<KanbanSquare />} /> }),
  ],
  navItems: [{ to: '/tasks', label: 'Zadania', icon: KanbanSquare, order: 20 }],
});
