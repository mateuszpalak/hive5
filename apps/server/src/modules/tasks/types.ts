import type { Agent, CreateTaskInput, Id } from '@hive/contracts';

/** Shared task wire types live in @hive/contracts (modules.ts); re-exported for module code. */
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

/** Entry of GET /api/tasks/assignees. */
export interface AssigneeOption {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatar: string | null;
  status?: Agent['status'];
}
