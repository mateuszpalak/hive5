import { queryClient, useSession, useWsEvent } from '@/shell';
import { automationKeys } from './api';

/** Keeps automation lists, details and run history fresh from WS events. */
export function AutomationsRealtime() {
  const { org } = useSession();
  const refresh = (id?: string) => {
    void queryClient.invalidateQueries({ queryKey: automationKeys.list(org.id) });
    if (id) {
      void queryClient.invalidateQueries({ queryKey: automationKeys.detail(org.id, id) });
      void queryClient.invalidateQueries({ queryKey: automationKeys.runs(org.id, id) });
    }
  };
  useWsEvent('automation.updated', ({ automation }) => refresh(automation.id));
  useWsEvent('automation.run.finished', ({ run }) => refresh(run.automationId));
  useWsEvent('automation.run.started', ({ run }) => refresh(run.automationId));
  useWsEvent('automation.deleted', ({ automationId }) => refresh(automationId));
  return null;
}
