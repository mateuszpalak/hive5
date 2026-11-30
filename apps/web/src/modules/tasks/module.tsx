import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { KanbanSquare } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { ChannelBoardOptions } from './channel-board';
import { tasksMessages } from './messages';
import { BoardsSection } from './Sidebar';

// The board (dnd-kit) is heavy — load it on first visit.
const TasksPage = lazyRouteComponent(() => import('./TasksPage'), 'TasksPage');

export default defineWebModule({
  id: 'tasks',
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
  // D36 / PLQ-460: the boards of the top bar's project (the project itself is chosen only in the top bar)
  sidebarSections: [{ id: 'tasks.boards', nav: '/tasks', order: 10, component: BoardsSection }],
  // PLQ-459 (D36): the channel's default board for tasks created from its messages
  slots: { 'channel.options': [{ id: 'tasks.channel-board', order: 20, component: ChannelBoardOptions }] },
});
