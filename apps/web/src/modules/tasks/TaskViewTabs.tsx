import { NavTabs } from '@/ui';
import { tasksMessages } from './messages';
import { useTasksViews, type TasksSearch } from './views';

export function TaskViewTabs({ search }: { search: TasksSearch }) {
  const views = useTasksViews();
  const current = search.view ?? (search.source ? `source-${search.source}` : 'all');
  return (
    <NavTabs
      width="full"
      className="pt-2"
      label={tasksMessages.t('views.group')}
      value={current}
      items={views.map(({ id, label, to, search: query, count }) => ({ id, label, to, ...(query ? { search: { ...query } } : {}), ...(count ? { count } : {}) }))}
    />
  );
}
