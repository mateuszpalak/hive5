import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { tasksMessages } from './messages';
import { tasksPaletteSources } from './palette';
import { NewTaskAction } from './panel-action';
import { BoardsSection } from './Sidebar';
import { useTasksViews, validateTasksSearch } from './views';

const TasksPage = lazyRouteComponent(() => import('./TasksPage'), 'TasksPage');

export default defineWebModule({
  id: 'tasks',
  paletteSources: tasksPaletteSources,
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage, validateSearch: validateTasksSearch }),
    createRoute({ getParentRoute: () => parent, path: '/tasks/$taskId', component: TasksPage, validateSearch: validateTasksSearch }),
  ],
  navItems: [
    {
      to: '/tasks',
      get label() {
        return tasksMessages.t('nav');
      },
      icon: KanbanSquare,
      order: 20,
      useViews: useTasksViews,
      panelAction: NewTaskAction,
      pageHasPanelAction: true,
    },
  ],
  sidebarSections: [{ id: 'tasks.boards', nav: '/tasks', order: 10, component: BoardsSection }],
});
