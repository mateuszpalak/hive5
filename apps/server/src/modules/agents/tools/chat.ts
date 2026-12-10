import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { channelInProject, channelOutsideProject } from '../tool-project.ts';
import { fail, ok, unavailable, type ToolDomain, type ToolScope } from './shared.ts';

function postMessage(s: ToolScope): ToolDefinition {
  const { c, caps, agentActor, runProject } = s;
  return defineTool({
    name: 'post_message',
    description:
      'Send a message in the team chat (by default to the conversation the request comes from). Markdown, @mentions. A run in a project writes only in its own conversation, in channels of that project and in channels without a project.',
    inputSchema: z.object({
      body: z.string().min(1).max(40_000),
      channelId: z.string().uuid().optional(),
      threadId: z.string().uuid().optional().describe('id of the thread root message'),
    }),
    handler: async (input) => {
      const chat = c.services.optional('chat');
      if (!chat) return unavailable('chat');
      const channelId = input.channelId ?? c.context.channelId;
      if (!channelId) return fail('No channel; give channelId.');
      if (!caps.postAnywhere && channelId !== c.context.channelId) {
        const channel = await chat.getChannel(channelId).catch(() => null);
        if (!channel || channel.kind !== 'public' || channel.orgId !== c.orgId) {
          return fail('This run can write only in the conversation the request comes from and in public channels; it was started by a webhook, an event or someone other than the owner.');
        }
      }
      if (channelId !== c.context.channelId) {
        const project = await runProject();
        if (project) {
          const channel = await chat.getChannel(channelId).catch(() => null);
          if (!channel || channel.orgId !== c.orgId) return fail('Channel not found.');
          if (!channelInProject(channel.projectId, project)) return fail(channelOutsideProject(project));
        }
      }
      const threadId = input.threadId ?? (input.channelId ? undefined : c.context.threadId);
      const conversationId = !input.channelId || input.channelId === c.context.channelId ? c.context['conversationId'] : undefined;
      const message = await chat.postMessage({
        channelId,
        author: agentActor,
        body: input.body,
        orgId: c.orgId,
        onBehalfOf: c.actingUserId,
        ...(threadId ? { threadId } : {}),
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
        metadata: { agentRunId: c.runId },
      });
      return ok({ posted: { id: message.id, channelId: message.channelId, threadId: message.threadId } });
    },
  });
}

export const chatTools: ToolDomain = {
  tools: (s) => [postMessage(s)],
};
