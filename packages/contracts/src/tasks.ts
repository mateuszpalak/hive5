import type { Id, IsoDate } from './primitives.ts';
import type { Actor } from './identity.ts';
import type { RunProvenance } from './runs.ts';

export const DEFAULT_TASK_COLUMNS = ['backlog', 'todo', 'in_progress', 'in_review', 'done'] as const;
export const DEFAULT_TASK_COLUMN_COLORS: Readonly<Record<(typeof DEFAULT_TASK_COLUMNS)[number], string>> = {
  backlog: '#9ca3af',
  todo: '#2563eb',
  in_progress: '#f59e0b',
  in_review: '#8b5cf6',
  done: '#16a34a',
};
export type TaskStatus = (typeof DEFAULT_TASK_COLUMNS)[number] | (string & {});
export type TaskPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type TaskSourceKind = 'hive' | 'linear' | 'sentry' | 'github';
export type TaskUpdateOrigin = 'hive' | 'internal' | Exclude<TaskSourceKind, 'hive'>;

export interface TaskConversationContext {
  channelId: Id;
  messageId: Id;
  threadId: Id | null;
}

export interface TaskContext {
  conversation?: TaskConversationContext;
  [key: string]: unknown;
}

export interface NewTaskContext extends TaskContext {
  conversation?: TaskConversationContext & { transcript: string };
}

export type TaskConversation = { readable: true; transcript: string } | { readable: false };

export type TaskConversationReader = { kind: 'person'; userId: Id } | { kind: 'unattended' };

export function withoutConversationTranscripts<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutConversationTranscripts) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]: [string, unknown]) => {
      if (key !== 'conversation' || !inner || typeof inner !== 'object' || Array.isArray(inner)) return [key, withoutConversationTranscripts(inner)];
      const { transcript: _transcript, ...reference } = inner as Record<string, unknown>;
      return [key, reference];
    }),
  ) as T;
}

export type TaskLink = { kind: 'message'; channelId: Id; messageId: Id } | { kind: 'workflow_run'; runId: Id } | { kind: 'knowledge'; docId: Id } | { kind: 'url'; url: string; title?: string };

export interface Task {
  id: Id;
  orgId: Id;
  projectId: Id;
  boardId: Id;
  repoId: Id | null;
  number: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: Actor | null;
  labels: string[];
  source: { kind: TaskSourceKind; externalId?: string; url?: string };
  context: TaskContext;
  links: TaskLink[];
  position: number;
  createdBy: Actor;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  dueAt: IsoDate | null;
  hidden?: boolean;
}

export interface CreateTaskInput {
  orgId: Id;
  projectId: Id;
  boardId?: Id;
  repoId?: Id | null;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: Actor | null;
  labels?: string[];
  source?: Task['source'];
  context?: NewTaskContext;
  links?: TaskLink[];
  dueAt?: IsoDate | null;
  startWorkflowId?: Id;
  startWorkflowProvenance?: RunProvenance;
  dedupeKey?: string;
}

export type UpdateTaskInput = Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'labels' | 'links' | 'position' | 'dueAt' | 'context' | 'boardId' | 'repoId'>>;
