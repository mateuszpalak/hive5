import { createHandoffBodySchema, type HandoffSource, type Id, type JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
import { chatLink } from './policy.ts';

export type HandoffSourceInput = { agentId: Id | null; prompt: string; context: JsonObject; source: HandoffSource };

export function createSourceResolver(ctx: ModuleContext) {
  return async function resolveSource(orgId: Id, requesterId: Id, body: ReturnType<typeof createHandoffBodySchema.parse>): Promise<HandoffSourceInput> {
    const src = body.source;
    const agents = ctx.services.optional('agents');
    switch (src.kind) {
      case 'run': {
        if (!src.id || !agents) throw badRequest(sm('noRunHandOff'));
        const run = await agents.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound(sm('runNotFound'));
        if (run.actingUserId !== requesterId) throw forbidden(sm('onlyPersonWhoStartedRunHand'));
        const { runnerTarget: _r, requestedRunner: _q, idempotencyKey: _i, handoffId: _h, handedOffRunId: _w, ...rest } = run.context as Record<string, unknown>;
        const context = run.status === 'waiting_for_runner' ? { ...rest, handedOffRunId: run.id } : rest;
        const agent = await agents.getAgent(run.agentId);
        const title = src.title || `Agent run ${agent?.name ?? ''}`.trim();
        const channelId = typeof run.context.channelId === 'string' ? run.context.channelId : null;
        if (channelId && typeof run.context['chatMessageId'] === 'string') {
          const chat = ctx.services.optional('chat');
          if (chat && !(await chat.canWrite(requesterId, channelId))) throw forbidden(sm('youHaveNoAccessConversation'));
          const threadId = typeof run.context.threadId === 'string' ? run.context.threadId : null;
          const conversationId = typeof run.context['conversationId'] === 'string' ? run.context['conversationId'] : null;
          return {
            agentId: run.agentId,
            prompt: body.prompt?.trim() || run.prompt,
            context: context as JsonObject,
            source: { kind: 'chat', id: run.context['chatMessageId'] as string, channelId, threadId, ...(conversationId ? { conversationId } : {}), title, link: chatLink(channelId, conversationId) },
          };
        }
        return {
          agentId: run.agentId,
          prompt: body.prompt?.trim() || run.prompt,
          context: context as JsonObject,
          source: { kind: 'run', id: run.id, title, link: `/agents/runs/${run.id}` },
        };
      }
      case 'task': {
        const tasks = ctx.services.optional('tasks');
        if (!src.id || !tasks) throw badRequest(sm('noTaskHandOff'));
        const task = await tasks.getTask(src.id);
        if (!task || task.orgId !== orgId) throw notFound(sm('taskNotFound'));
        const agentId = body.agentId ?? (task.assignee?.kind === 'agent' ? task.assignee.id : null);
        if (!agentId) throw badRequest(sm('chooseAgentShouldDoTask'));
        const prompt = body.prompt?.trim() || `Do the task #${task.number}: ${task.title}\n\n${task.description}`.trim();
        return {
          agentId,
          prompt,
          context: { taskId: task.id, projectId: task.projectId, trigger: 'handoff' },
          source: { kind: 'task', id: task.id, title: src.title || `#${task.number} ${task.title}`, link: `/tasks/${task.id}` },
        };
      }
      case 'workflow_step': {
        const workflows = ctx.services.optional('workflows');
        if (!src.id || !src.nodeId || !workflows) throw badRequest(sm('noWorkflowStepHandOff'));
        const run = await workflows.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound(sm('workflowRunNotFound'));
        await workflows.checkStepHandoff({ runId: run.id, nodeId: src.nodeId, actingUserId: requesterId });
        return {
          agentId: null,
          prompt: body.prompt?.trim() ?? '',
          context: {},
          source: { kind: 'workflow_step', id: run.id, nodeId: src.nodeId, title: src.title || `Step ${src.nodeId}`, link: `/workflows/runs/${run.id}` },
        };
      }
      case 'chat': {
        const chat = ctx.services.optional('chat');
        if (!src.channelId || !chat) throw badRequest(sm('noConversationHandOff'));
        if (!(await chat.canWrite(requesterId, src.channelId))) throw forbidden(sm('youHaveNoAccessConversation'));
        const channel = await chat.getChannel(src.channelId);
        if (!channel || channel.orgId !== orgId) throw notFound(sm('conversationNotFound'));
        if (!body.agentId) throw badRequest(sm('chooseAgentShouldReply'));
        if (!body.prompt?.trim()) throw badRequest(sm('writeWhatAgentShouldDo'));
        const threadId = src.threadId ?? null;
        const conversationId = channel.kind === 'dm' || channel.kind === 'group_dm' ? (src.conversationId ?? null) : null;
        return {
          agentId: body.agentId,
          prompt: body.prompt.trim(),
          context: {
            channelId: src.channelId,
            ...(threadId ? { threadId } : {}),
            ...(conversationId ? { conversationId } : {}),
            ...(channel.projectId ? { projectId: channel.projectId } : {}),
            trigger: 'handoff',
          },
          source: {
            kind: 'chat',
            channelId: src.channelId,
            threadId,
            ...(conversationId ? { conversationId } : {}),
            title: src.title || 'Conversation with an agent',
            link: chatLink(src.channelId, conversationId),
          },
        };
      }
      case 'manual': {
        if (!body.agentId || !body.prompt?.trim()) throw badRequest(sm('chooseAgentWriteInstruction'));
        return { agentId: body.agentId, prompt: body.prompt.trim(), context: { trigger: 'handoff' }, source: { kind: 'manual', title: src.title || 'Request', link: '/team' } };
      }
    }
  };
}
