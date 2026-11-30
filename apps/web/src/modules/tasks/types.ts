import type { Agent, Id, IsoDate, Task, TaskActivity, TaskBoard, TaskColumn, TaskComment } from '@hive/contracts';

export type { TaskBoard, TaskColumn, TaskComment, TaskActivityKind, TaskActivity, TaskAgentRun } from '@hive/contracts';

// Mirrors apps/server/src/modules/tasks/types.ts (wire format of /api/tasks).

export interface AssigneeOption {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatar: string | null;
  status?: Agent['status'];
}

export interface AssigneesResponse {
  users: AssigneeOption[];
  agents: AssigneeOption[];
  agentsAvailable: boolean;
}

/** What the board screen shows: one board's id or every board of the project („Wszystkie tablice”). */
export type BoardView = Id | 'all';

export interface BoardResponse {
  project: { id: Id; name: string; slug: string };
  /** D36 (absent on servers without `task-boards`): the shown board, null for „Wszystkie tablice” */
  board?: TaskBoard | null;
  boards?: TaskBoard[];
  /** lanes: the board's columns, or the union of every board's columns by key */
  columns: TaskColumn[];
  /** columns of every board of the project */
  boardColumns?: Record<Id, TaskColumn[]>;
  /** tasks per board */
  boardCounts?: Record<Id, number>;
  tasks: Task[];
}

export interface TaskDetailResponse {
  task: Task;
  comments: TaskComment[];
  activity: TaskActivity[];
  columns: TaskColumn[];
  /** D36: the project's boards (absent on older servers) */
  boards?: TaskBoard[];
  key: string;
}

export interface WorkflowOption {
  id: Id;
  name: string;
  description: string;
  projectId: Id | null;
}

export interface LinearStatus {
  installed: boolean;
  configured: boolean;
  error: string | null;
  lastSyncAt: IsoDate | null;
  lastError: string | null;
  created: number;
  updated: number;
  skipped: number;
  pushStatus: boolean;
  syncIntervalMinutes: number;
  webhookConfigured: boolean;
  webhookUrl: string;
}
