import { TaskDrawer } from './TaskDrawer';
import type { useTaskRoute } from './use-task-route';

export function TaskDrawerHost({ route: { drawer, drawerTaskId, close }, labels }: { route: ReturnType<typeof useTaskRoute>; labels: string[] }) {
  if (!drawer.mounted || !drawerTaskId) return null;
  return (
    <div ref={drawer.ref} className="contents">
      <TaskDrawer taskId={drawerTaskId} state={drawer.state} onClose={close} labelSuggestions={labels} />
    </div>
  );
}
