import type { ChannelBoard, Id } from '@hive/contracts';

export interface TaskBoardOption {
  id: Id;
  name: string;
  isDefault: boolean;
}

/**
 * PLQ-459 (D36): the board "Create a task from the conversation" starts with: the channel's default board
 * (when it is in the chosen project), else the last board the person opened in that project
 * (never "All boards"), else the project's default board.
 */
export function defaultTaskBoard(input: { projectId: Id; boards: TaskBoardOption[]; channelBoard: ChannelBoard | null | undefined; lastBoard: Id | 'all' | undefined }): Id | null {
  const { projectId, boards, channelBoard, lastBoard } = input;
  if (boards.length === 0) return null;
  if (channelBoard && channelBoard.projectId === projectId && boards.some((b) => b.id === channelBoard.boardId)) return channelBoard.boardId;
  if (lastBoard && lastBoard !== 'all' && boards.some((b) => b.id === lastBoard)) return lastBoard;
  return (boards.find((b) => b.isDefault) ?? boards[0]!).id;
}

/** The project the dialog starts with: the channel's, else the project of the channel's default board, else the current one. */
export function defaultTaskProject(input: { channelProjectId: Id | null | undefined; channelBoard: ChannelBoard | null | undefined; currentProjectId: Id | null | undefined; projectIds: Id[] }): Id {
  const known = (id: Id | null | undefined): id is Id => Boolean(id) && input.projectIds.includes(id!);
  if (known(input.channelProjectId)) return input.channelProjectId;
  if (known(input.channelBoard?.projectId)) return input.channelBoard.projectId;
  if (known(input.currentProjectId)) return input.currentProjectId;
  return input.projectIds[0] ?? '';
}
