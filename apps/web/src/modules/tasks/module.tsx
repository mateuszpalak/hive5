import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { ProjectsSection } from './Sidebar';

// The board (dnd-kit) is heavy — load it on first visit.
const TasksPage = lazyRouteComponent(() => import('./TasksPage'), 'TasksPage');

export default defineWebModule({
  id: 'tasks',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage }),
    createRoute({ getParentRoute: () => parent, path: '/tasks/$taskId', component: TasksPage }),
  ],
  navItems: [{ to: '/tasks', label: 'Zadania', icon: KanbanSquare, order: 20 }],
  sidebarSections: [{ id: 'tasks.projects', nav: '/tasks', order: 10, component: ProjectsSection }],
});
