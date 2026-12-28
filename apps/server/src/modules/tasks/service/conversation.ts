import type { Actor, Id, NewTaskContext, Task, TaskConversation, TaskConversationReader, TaskLink } from '@hive/contracts';
import { forbidden, sm } from '../../../sdk.ts';
import type { CreateFromConversationInput } from '../types.ts';
import type { TasksDeps } from './deps.ts';
import type { TaskCreation } from './tasks.ts';

export type TaskConversations = ReturnType<typeof createTaskConversations>;

export function createTaskConversations(deps: Pick<TasksDeps, 'ctx' | 'db' | 'loadRow'>) {
  const { ctx, db, loadRow } = deps;

  async function mayRead(channelId: Id, reader: TaskConversationReader): Promise<boolean> {
    const chat = ctx.services.optional('chat');
    if (!chat) return false;
    if (reader.kind === 'person') return chat.canRead(reader.userId, channelId);
    return (await chat.getChannel(channelId))?.kind === 'public';
  }

  async function readConversation(taskId: Id, reader: TaskConversationReader): Promise<TaskConversation | null> {
    const conversation = (await loadRow(db, taskId))?.context?.conversation;
    if (!conversation) return null;
    return (await mayRead(conversation.channelId, reader)) ? { readable: true, transcript: conversation.transcript ?? '' } : { readable: false };
  }

  return { readConversation };
}

export function createTaskFromConversation(deps: Pick<TasksDeps, 'ctx'>, creation: Pick<TaskCreation, 'createTask'>) {
  const { ctx } = deps;
  const { createTask } = creation;

  async function createFromConversation(input: CreateFromConversationInput, actor: Actor): Promise<Task> {
    const chat = ctx.services.chat;
    const transcript = await chat.getThreadTranscript({ messageId: input.messageId, includeThread: input.includeThread ?? true });
    if (actor.kind === 'user') {
      const allowed = await chat.canRead(actor.id, transcript.channelId);
      if (!allowed) throw forbidden(sm('youHaveNoAccessConversation'));
    }
    const root = transcript.messages.find((m) => m.id === (transcript.threadId ?? input.messageId)) ?? transcript.messages[0];
    const firstLine =
      (root?.body ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) ?? 'Task from a conversation';
    const title = input.title?.trim() || (firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine);
    const context: NewTaskContext = {
      conversation: { channelId: transcript.channelId, messageId: input.messageId, threadId: transcript.threadId, transcript: transcript.markdown },
    };
    const links: TaskLink[] = [{ kind: 'message', channelId: transcript.channelId, messageId: input.messageId }];
    return createTask(
      {
        orgId: input.orgId,
        projectId: input.projectId,
        ...(input.boardId ? { boardId: input.boardId } : {}),
        title,
        description: input.description ?? '',
        priority: input.priority ?? 'none',
        assignee: input.assignee ?? null,
        labels: input.labels ?? [],
        context,
        links,
        ...(input.startWorkflowId ? { startWorkflowId: input.startWorkflowId } : {}),
      },
      actor,
    );
  }

  return { createFromConversation };
}
