import { z } from 'zod';
import type { TaskPriority, UpdateTaskInput } from '@hive/contracts';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { createOutsideProject, taskOutsideProject } from '../tool-project.ts';
import { fail, ok, unavailable, type ToolDomain, type ToolScope } from './shared.ts';

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const satisfies readonly TaskPriority[];

function getTask(s: ToolScope): ToolDefinition {
  const { c, caps, runProject } = s;
  return defineTool({
    name: 'get_task',
    description: 'Get a task from the board (title, description, status, assignee, context).',
    readOnly: true,
    inputSchema: z.object({ taskId: z.string().uuid() }),
    handler: async ({ taskId }) => {
      const tasks = c.services.optional('agentTasks');
      if (!tasks) return unavailable('tasks');
      const task = await tasks.getTask(taskId);
      if (!task || task.orgId !== c.orgId) return fail('Task not found.');
      const project = await runProject();
      if (project && task.projectId !== project.id) return fail(taskOutsideProject(project));
      const conversation = task.context.conversation ? await tasks.readConversation(taskId, caps.personalMemory ? { kind: 'person', userId: c.actingUserId } : { kind: 'unattended' }) : null;
      return ok({ task, ...(conversation ? { conversation } : {}) });
    },
  });
}

function createTask(s: ToolScope): ToolDefinition {
  const { c, agentActor, defaultProjectId, runProject } = s;
  return defineTool({
    name: 'create_task',
    description: 'Create a task on the project kanban board.',
    inputSchema: z.object({
      title: z.string().min(1).max(300),
      description: z.string().max(50_000).default(''),
      projectId: z.string().uuid().optional().describe('by default the project of the current request; a run in a project creates tasks only there'),
      status: z.string().max(40).optional(),
      priority: z.enum(PRIORITIES).default('none'),
      labels: z.array(z.string().max(40)).max(20).default([]),
      assignToMe: z.boolean().default(false).describe('assign the task to yourself (the agent)'),
    }),
    handler: async (input) => {
      const tasks = c.services.optional('agentTasks');
      if (!tasks) return unavailable('tasks');
      const project = await runProject();
      if (project && input.projectId && input.projectId !== project.id) return fail(createOutsideProject(project));
      const projectId = input.projectId ?? project?.id ?? defaultProjectId;
      if (!projectId) return fail('No project; give projectId.');
      const task = await tasks.createTask(
        {
          orgId: c.orgId,
          projectId,
          ...(c.context.channelId ? { channelId: c.context.channelId } : {}),
          title: input.title,
          description: input.description,
          priority: input.priority,
          labels: input.labels,
          ...(input.status ? { status: input.status } : {}),
          ...(input.assignToMe ? { assignee: agentActor } : {}),
          context: { createdByAgentRun: c.runId, ...(c.context.taskId ? { parentTaskId: c.context.taskId } : {}) },
        },
        agentActor,
      );
      return ok({ task: { id: task.id, number: task.number, title: task.title, status: task.status } });
    },
  });
}

function updateTask(s: ToolScope): ToolDefinition {
  const { c, agentActor, runProject } = s;
  return defineTool({
    name: 'update_task',
    description: 'Update a task: status (e.g. in_progress, in_review, done), title, description, priority, labels or assignee.',
    inputSchema: z.object({
      taskId: z.string().uuid().optional().describe('by default the task of the current request'),
      title: z.string().min(1).max(300).optional(),
      description: z.string().max(50_000).optional(),
      status: z.string().max(40).optional(),
      priority: z.enum(PRIORITIES).optional(),
      labels: z.array(z.string().max(40)).max(20).optional(),
      assignee: z.enum(['me', 'acting_user', 'nobody']).optional().describe('me = this agent, acting_user = the person you act for'),
    }),
    handler: async (input) => {
      const tasks = c.services.optional('agentTasks');
      if (!tasks) return unavailable('tasks');
      const taskId = input.taskId ?? c.context.taskId;
      if (!taskId) return fail('Give taskId.');
      const existing = await tasks.getTask(taskId);
      if (!existing || existing.orgId !== c.orgId) return fail('Task not found.');
      const project = await runProject();
      if (project && existing.projectId !== project.id) return fail(taskOutsideProject(project));
      const patch: UpdateTaskInput = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.description !== undefined) patch.description = input.description;
      if (input.status !== undefined) patch.status = input.status;
      if (input.priority !== undefined) patch.priority = input.priority;
      if (input.labels !== undefined) patch.labels = input.labels;
      if (input.assignee) patch.assignee = input.assignee === 'me' ? agentActor : input.assignee === 'acting_user' ? { kind: 'user', id: c.actingUserId } : null;
      if (Object.keys(patch).length === 0) return fail('Nothing to change.');
      const task = await tasks.updateTask(taskId, patch, agentActor);
      return ok({ task: { id: task.id, number: task.number, title: task.title, status: task.status, priority: task.priority } });
    },
  });
}

export const taskTools: ToolDomain = {
  tools: (s) => [getTask(s), createTask(s), updateTask(s)],
};
