import type { AgentsService } from './agents.ts';
import type { TasksService } from './tasks.ts';
import type { WorkflowsService } from './workflows.ts';

export type ChatAgentsPort = Pick<AgentsService, 'getAgent' | 'listAgents' | 'canReadRun' | 'runAgent' | 'steerRun' | 'checkChain' | 'eraseConversationRuns'>;
export type ChatTasksPort = Pick<TasksService, 'createTask' | 'listBoards'>;
export type ChatWorkflowsPort = Pick<WorkflowsService, 'listDefinitions'>;
export type AgentTasksPort = Pick<TasksService, 'getTask' | 'createTask' | 'updateTask' | 'listBoards'>;
export type AgentWorkflowsPort = Pick<WorkflowsService, 'getRun' | 'startRevision' | 'decideGateAsAgent'>;
export type TaskWorkflowsPort = Pick<WorkflowsService, 'listDefinitions' | 'startRun'>;

export interface HivePorts {
  chatAgents: ChatAgentsPort;
  chatTasks: ChatTasksPort;
  chatWorkflows: ChatWorkflowsPort;
  agentTasks: AgentTasksPort;
  agentWorkflows: AgentWorkflowsPort;
  taskWorkflows: TaskWorkflowsPort;
}
