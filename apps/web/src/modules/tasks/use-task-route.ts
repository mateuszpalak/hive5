import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import type { Task, TaskSourceKind } from '@hive/contracts';
import { usePresence } from '@/ui';
import type { TasksSearch } from './views';

export function useTaskRoute() {
  const { taskId } = useParams({ strict: false }) as { taskId?: string };
  const search = useSearch({ strict: false }) as TasksSearch;
  const navigate = useNavigate();
  const keep = useMemo(() => ({ ...(search.view ? { view: search.view } : {}), ...(search.source ? { source: search.source } : {}) }), [search.view, search.source]);
  const open = useCallback((task: Task) => void navigate({ to: '/tasks/$taskId', params: { taskId: task.id }, search: keep as never }), [navigate, keep]);
  const close = useCallback(() => void navigate({ to: '/tasks', search: keep as never }), [navigate, keep]);
  const setSource = useCallback(
    (next: 'all' | TaskSourceKind) =>
      void navigate({
        to: taskId ? '/tasks/$taskId' : '/tasks',
        params: taskId ? { taskId } : {},
        search: { ...(search.view ? { view: search.view } : {}), ...(next === 'all' ? {} : { source: next }) } as never,
      }),
    [navigate, taskId, search.view],
  );
  const [drawerTaskId, setDrawerTaskId] = useState(taskId);
  if (taskId && taskId !== drawerTaskId) setDrawerTaskId(taskId);
  const drawer = usePresence(!!taskId);
  return { taskId, search, open, close, setSource, drawerTaskId, drawer };
}
