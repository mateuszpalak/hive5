import type { Agent, CreateTaskInput, Id } from '@hive/contracts';

export type {
  AssignAgentInput,
  CreateFromConversationInput,
  IntegrationEventPayload,
  MoveTaskInput,
  TaskActivity,
  TaskActivityKind,
  TaskAgentRun,
  TaskBoard,
  TaskColumn,
  TaskComment,
  TaskFilter,
} from '@hive/contracts';

export type { CreateTaskInput };

export interface AssigneeOption {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatar: string | null;
  status?: Agent['status'];
}
