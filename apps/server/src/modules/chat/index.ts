import type { ModuleContext } from '../../sdk.ts';
import { chatDashboard } from './dashboard.ts';
import { ChatActions } from './actions.ts';
import { AgentRunner } from './agent-runner.ts';
import { registerAttachmentRoutes } from './attachment-routes.ts';
import { registerRoutes } from './routes.ts';
import { Chat } from './service.ts';
import './types.ts';

const ATTACHMENT_GC_INTERVAL_MS = 3600_000;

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
  await registerAttachmentRoutes(ctx, chat.attachments);

  // unposted uploads expire, unreferenced blobs are swept
  let gcTimer: NodeJS.Timeout | null = null;
  let firstGc: NodeJS.Timeout | null = null;
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(chatDashboard(ctx.db));
    const gc = () =>
      void chat.attachments
        .gc()
        .then((r) => (r.orphans || r.blobs) && ctx.log.info(r, 'attachments gc'))
        .catch((err) => ctx.log.warn({ err }, 'attachments gc failed'));
    gcTimer = setInterval(gc, ATTACHMENT_GC_INTERVAL_MS);
    gcTimer.unref();
    firstGc = setTimeout(gc, 30_000);
    firstGc.unref();
  });

  ctx.onClose(async () => {
    if (gcTimer) clearInterval(gcTimer);
    if (firstGc) clearTimeout(firstGc);
    await runner.cancelAll();
  });
}
