import type { Agent, Id, IsoDate, Task, TaskActivity, TaskBoard, TaskColumn, TaskComment } from '@hive/contracts';

export type { TaskBoard, TaskColumn, TaskComment, TaskActivityKind, TaskActivity, TaskAgentRun } from '@hive/contracts';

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

export type BoardView = Id | 'all';

export interface BoardResponse {
  project: { id: Id; name: string; slug: string };
  board?: TaskBoard | null;
  boards?: TaskBoard[];
  columns: TaskColumn[];
  boardColumns?: Record<Id, TaskColumn[]>;
  boardCounts?: Record<Id, number>;
  tasks: Task[];
}

export interface TaskDetailResponse {
  task: Task;
  comments: TaskComment[];
  activity: TaskActivity[];
  columns: TaskColumn[];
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
