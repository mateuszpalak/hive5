import { useCallback } from 'react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import type { BoardView } from './types';

/**
 * D36: the board shown on Zadania, remembered per person and project (`UserSettings.tasks.lastBoard`).
 * `remembered` undefined = the project's default board. Shared by the page header and the section
 * sidebar, so both show and change the same board.
 */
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
