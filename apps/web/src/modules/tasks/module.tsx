import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { tasksMessages } from './messages';
import { tasksPaletteSources } from './palette';
import { BoardsSection } from './Sidebar';

const TasksPage = lazyRouteComponent(() => import('./TasksPage'), 'TasksPage');

export default defineWebModule({
  id: 'tasks',
  paletteSources: tasksPaletteSources,
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage }),
    createRoute({ getParentRoute: () => parent, path: '/tasks/$taskId', component: TasksPage }),
  ],
  navItems: [
    {
      to: '/tasks',
      get label() {
        return tasksMessages.t('nav');
      },
      icon: KanbanSquare,
      order: 20,
    },
  ],
  sidebarSections: [{ id: 'tasks.boards', nav: '/tasks', order: 10, component: BoardsSection }],
});
