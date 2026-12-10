import type { Id } from '@hive/contracts';

export type { TaskBoard, TaskColumn, TaskComment, TaskActivityKind, TaskActivity, TaskAgentRun } from '@hive/contracts';

export type BoardView = Id | 'all';

export type {
  TaskAssigneeOption as AssigneeOption,
  TaskAssigneesResponse as AssigneesResponse,
  TaskBoardResponse as BoardResponse,
  TaskDetailResponse,
  TaskWorkflowOption as WorkflowOption,
  TaskLinearStatus as LinearStatus,
} from '@hive/contracts';
