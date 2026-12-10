import { useCallback } from 'react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import type { BoardView } from './types';

export function useRememberedBoard(projectId: Id | null): { remembered: BoardView | undefined; setView: (next: BoardView | null) => void } {
  const { settings, updateSettings } = useSession();
  const remembered = projectId ? settings.tasks?.lastBoard?.[projectId] : undefined;
  const setView = useCallback(
    (next: BoardView | null) => {
      if (!projectId) return;
      const lastBoard = { ...(settings.tasks?.lastBoard ?? {}) };
      if (next) lastBoard[projectId] = next;
      else delete lastBoard[projectId];
      void updateSettings({ tasks: { ...(settings.tasks ?? {}), lastBoard } }).catch(() => {});
    },
    [projectId, settings.tasks, updateSettings],
  );
  return { remembered, setView };
}
