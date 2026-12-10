import { z } from 'zod';
import type { ModuleContext } from '../../../sdk.ts';
import { notFound, sm } from '../../../sdk.ts';
import type { ChatActions } from '../actions.ts';
import type { AgentRunner } from '../agent-runner.ts';
import type { ChatChoices } from '../choices.ts';
import type { Chat } from '../service.ts';

export const uuid = z.string().uuid();
export const mention = z.object({ kind: z.enum(['user', 'agent']), id: uuid });
export const idParam = z.object({ id: uuid });

export function stripUndefined<T extends Record<string, unknown>>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export type ChatRoutes = ReturnType<typeof createChatRoutes>;

export function createChatRoutes(ctx: ModuleContext, chat: Chat, runner: AgentRunner, actions: ChatActions, choices: ChatChoices) {
  const member = { preHandler: ctx.auth.requireOrgRole('member') };

  const loadMessage = async (userId: string, orgId: string, messageId: string) => {
    const message = await chat.getMessage(messageId);
    if (!message) throw notFound(sm('messageNotFound'));
    const access = await chat.requireRead(userId, message.channelId);
    if (access.channel.orgId !== orgId) throw notFound(sm('messageNotFound'));
    return { message, access };
  };
  const loadChannel = async (userId: string, orgId: string, channelId: string) => {
    const access = await chat.requireRead(userId, channelId);
    if (access.channel.orgId !== orgId) throw notFound(sm('channelNotFound'));
    return access;
  };

  return { ctx, chat, runner, actions, choices, member, loadMessage, loadChannel };
}
