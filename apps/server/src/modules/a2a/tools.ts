import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import type { Id } from '@hive/contracts';
import type { RemoteAgents } from './remote.ts';
import * as repo from './repo.ts';
import type { ModuleContext } from '../../sdk.ts';
import { a2aOn } from './server.ts';

const MODULE_OFF = 'Remote A2A agents are turned off in this organization.';

/**
 * Agent tools for delegating to remote A2A agents, added to a run by the agents module through
 * `ctx.services.a2a.agentTools(orgId)` (server-only declaration merging in service.ts). The runner
 * leaves them out while the a2a module is off in the org; the handlers re-check the switch, since
 * it may change during a run (PLQ-640, D86).
 */
export function remoteAgentTools(ctx: ModuleContext, remote: RemoteAgents, orgId: Id): ToolDefinition[] {
  const list = defineTool({
    name: 'list_remote_agents',
    description: 'List of the organization remote A2A agents (slug, name, description, skills) that tasks can be delegated to.',
    inputSchema: z.object({}),
    readOnly: true,
    async handler() {
      if (!(await a2aOn(ctx, orgId))) return { content: MODULE_OFF, isError: true };
      const agents = (await repo.listRemoteAgents(ctx.db, orgId)).filter((a) => a.enabled);
      return {
        content: agents.map((a) => ({
          slug: a.slug,
          name: a.name,
          description: a.card?.description ?? '',
          skills: (a.card?.skills ?? []).map((s) => ({ id: s.id, name: s.name, description: s.description })),
          status: a.status,
        })),
      };
    },
  });

  const delegate = defineTool({
    name: 'delegate_to_remote_agent',
    description:
      'Sends a message to a remote A2A agent and waits for the result. Give `contextId` from the previous answer to continue the same conversation, and `taskId` when the agent asks for more information (input-required).',
    inputSchema: z.object({
      agent: z.string().min(1).describe('slug of the remote agent'),
      message: z.string().min(1).max(100_000),
      contextId: z.string().optional(),
      taskId: z.string().optional(),
    }),
    async handler(input, call) {
      if (!(await a2aOn(ctx, orgId))) return { content: MODULE_OFF, isError: true };
      const agent = await repo.getRemoteAgentBySlug(ctx.db, call.orgId, input.agent);
      if (!agent || agent.orgId !== orgId) return { content: `Remote agent @${input.agent} not found`, isError: true };
      try {
        const task = await remote.send({
          remoteAgentId: agent.id,
          actingUserId: call.actingUserId,
          text: input.message,
          contextId: input.contextId ?? null,
          taskId: input.taskId ?? null,
          context: { source: 'agent', ...(call.agentId ? { agentId: call.agentId } : {}), ...(call.runId ? { runId: call.runId } : {}) },
          ...(call.signal ? { signal: call.signal } : {}),
        });
        return {
          content: { state: task.state, output: task.output, error: task.error, contextId: task.contextId, taskId: task.taskId, artifacts: task.artifacts },
          isError: task.state === 'failed' || task.state === 'rejected',
        };
      } catch (err) {
        return { content: (err as Error).message, isError: true };
      }
    },
  });

  return [list as ToolDefinition, delegate as ToolDefinition];
}
