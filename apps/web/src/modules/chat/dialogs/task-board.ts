import type { Id } from '@hive/contracts';

export interface TaskBoardOption {
  id: Id;
  name: string;
  isDefault: boolean;
}

export function defaultTaskBoard(input: { boards: TaskBoardOption[]; lastBoard: Id | 'all' | undefined }): Id | null {
  const { boards, lastBoard } = input;
  if (boards.length === 0) return null;
  if (lastBoard && lastBoard !== 'all' && boards.some((b) => b.id === lastBoard)) return lastBoard;
  return (boards.find((b) => b.isDefault) ?? boards[0]!).id;
}

export function defaultTaskProject(input: { channelProjectId: Id | null | undefined; currentProjectId: Id | null | undefined; projectIds: Id[] }): Id {
  const known = (id: Id | null | undefined): id is Id => Boolean(id) && input.projectIds.includes(id!);
  if (known(input.channelProjectId)) return input.channelProjectId;
  if (known(input.currentProjectId)) return input.currentProjectId;
  return input.projectIds[0] ?? '';
}
