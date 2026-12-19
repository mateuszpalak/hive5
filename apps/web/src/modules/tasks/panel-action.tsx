import { useNavigate, useRouterState } from '@tanstack/react-router';
import { SidebarAddButton } from '@/shell';
import { openNewTask } from './new-task';
import { tasksMessages } from './messages';

export function NewTaskAction() {
  const navigate = useNavigate();
  const onTasks = useRouterState({ select: (s) => s.location.pathname === '/tasks' || s.location.pathname.startsWith('/tasks/') });
  const open = () => {
    openNewTask();
    if (!onTasks) void navigate({ to: '/tasks' });
  };
  return <SidebarAddButton label={tasksMessages.t('newTask')} onClick={open} />;
}
