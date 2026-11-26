import type { ModuleContext } from '../../sdk.ts';
import { ChatActions } from './actions.ts';
import { AgentRunner } from './agent-runner.ts';
import { registerRoutes } from './routes.ts';
import { Chat } from './service.ts';
import './types.ts';

/**
 * Chat module (PLAN §3): channels, DMs, threads, reactions, mentions, unread, search, agent turns
 * streamed into conversations, and the „Utwórz zadanie z rozmowy” / „Zapisz do wiedzy” actions.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const chat = new Chat(ctx);
  const runner = new AgentRunner(ctx, chat);
  const actions = new ChatActions(ctx, chat);

  ctx.services.provide('chat', chat);

  // WS audiences: { channel: id } → user members; topic "channel:<id>" → anyone who may read it
  ctx.bus.registerAudienceResolver('channel', (channelId) => chat.getChannelUserIds(channelId));
  ctx.bus.registerTopicAuthorizer('channel', async (userId, topic) => chat.canRead(userId, topic.slice('channel:'.length)));

  // mentions of agents / DMs to agents start an agent turn (runs in the background)
  ctx.bus.on('chat.message.created', async ({ message }) => {
    try {
      await runner.handleMessage(message);
    } catch (err) {
      ctx.log.error({ err, messageId: message.id }, 'agent dispatch failed');
    }
  });

  // new org members join the default channels
  ctx.bus.on('org.member.added', async ({ member }) => {
    await chat.ensureDefaults(member.orgId, member.userId);
  });

  registerRoutes(ctx, chat, runner, actions);

  ctx.onClose(() => runner.cancelAll());
}
