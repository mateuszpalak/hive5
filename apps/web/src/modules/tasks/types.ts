import type { Agent, Id, IsoDate, Task, TaskActivity, TaskColumn, TaskComment } from '@hive/contracts';

export type { TaskColumn, TaskComment, TaskActivityKind, TaskActivity, TaskAgentRun } from '@hive/contracts';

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

export interface BoardResponse {
  project: { id: Id; name: string; slug: string };
  columns: TaskColumn[];
  tasks: Task[];
}

export interface TaskDetailResponse {
  task: Task;
  comments: TaskComment[];
  activity: TaskActivity[];
  columns: TaskColumn[];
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

