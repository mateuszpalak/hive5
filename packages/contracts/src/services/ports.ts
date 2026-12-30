import type { Actor } from '../identity.ts';
import type { CreateTaskInput, Task, TaskSourceKind, TaskUpdateOrigin, UpdateTaskInput } from '../tasks.ts';
import type { Id, JsonObject } from '../primitives.ts';
import type { TaskActivity, TaskActivityKind } from '../modules.ts';
import type { ExternalWorkspaceSource } from '../local-sessions.ts';
import type { AgentsService } from './agents.ts';
import type { AutomationsService } from './automations.ts';
import type { TasksService } from './tasks.ts';
import type { WorkflowsService } from './workflows.ts';

export type ChatAgentsPort = Pick<AgentsService, 'getAgent' | 'listAgents' | 'canReadRun' | 'runAgent' | 'steerRun' | 'checkChain' | 'eraseConversationRuns'>;
export type ChatTasksPort = Pick<TasksService, 'createTask' | 'listBoards'>;
export type ChatWorkflowsPort = Pick<WorkflowsService, 'listDefinitions'>;
export type AgentTasksPort = Pick<TasksService, 'getTask' | 'readConversation' | 'createTask' | 'updateTask' | 'listBoards'>;
export type AgentWorkflowsPort = Pick<WorkflowsService, 'getRun' | 'startRevision' | 'decideGateAsAgent' | 'recordBrowserCheck'>;
export type TaskWorkflowsPort = Pick<WorkflowsService, 'listDefinitions' | 'startRun' | 'runLabels'>;

export interface AppAutomationsPort extends Pick<AutomationsService, 'emitTrigger'> {
  isOn(orgId: Id): Promise<boolean>;
}

export interface HivePorts {
  taskSync: TaskSyncPort;
  chatAgents: ChatAgentsPort;
  chatTasks: ChatTasksPort;
  chatWorkflows: ChatWorkflowsPort;
  agentTasks: AgentTasksPort;
  agentWorkflows: AgentWorkflowsPort;
  taskWorkflows: TaskWorkflowsPort;
  workspaceGate: WorkspaceGatePort;
  appAutomations: AppAutomationsPort;
}

export interface TaskSyncPort {
  findBySource(orgId: Id, kind: TaskSourceKind, externalId: string): Promise<Task | null>;
  listBySource(projectId: Id, kind: TaskSourceKind): Promise<Task[]>;
  setHidden(taskIds: readonly Id[], hidden: boolean): Promise<void>;
  isTombstoned(orgId: Id, kind: TaskSourceKind, externalId: string): Promise<boolean>;
  createTask(input: CreateTaskInput, actor: Actor, options: { origin: TaskUpdateOrigin }): Promise<Task>;
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor, options: { origin: TaskUpdateOrigin; silent?: boolean }): Promise<Task>;
  recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data?: JsonObject): Promise<TaskActivity>;
}

export interface WorkspaceGatePort {
  assertOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<void>;
}
