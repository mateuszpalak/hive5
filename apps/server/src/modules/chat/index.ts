import type { ModuleManifestInput } from '../../sdk.ts';
import { chatDashboard } from './dashboard.ts';
import { ChatActions } from './actions.ts';
import { AgentRunner } from './agent-runner.ts';
import { registerAttachmentRoutes } from './attachment-routes.ts';
import { chatChoicesDashboard } from './decision-dashboard.ts';
import { registerDecisionRoutes } from './decision-routes.ts';
import { DecisionTokens } from './decision-tokens.ts';
import { ChatChoices } from './choices.ts';
import { registerRoutes } from './routes/index.ts';
import { createChat } from './service.ts';
import './types.ts';
import { registerV3Routes } from './v3-routes.ts';
import { chatSettings, type ChatContext } from './settings.ts';

export const manifest = { id: 'chat', optional: false, requires: [], settings: chatSettings } satisfies ModuleManifestInput;

const ATTACHMENT_GC_INTERVAL_MS = 3600_000;
const REMINDER_TICK_MS = 20_000;
const TTL_SWEEP_MS = 10 * 60_000;

export async function register(ctx: ChatContext): Promise<void> {
  const chat = createChat(ctx);
  const runner = new AgentRunner(ctx, chat);
  const actions = new ChatActions(ctx, chat);
  const choices = new ChatChoices(ctx, chat);

  ctx.services.provide('chat', chat);

  ctx.bus.registerAudienceResolver('channel', (channelId) => chat.audienceCache.userIds(channelId));
  ctx.identity.onMembershipChange(() => chat.audienceCache.invalidate());
  ctx.bus.registerTopicAuthorizer('channel', async (userId, topic) => chat.canRead(userId, topic.slice('channel:'.length)));

  ctx.bus.on('chat.message.created', async ({ message }) => {
    try {
      await runner.handleMessage(message);
    } catch (err) {
      ctx.log.error({ err, messageId: message.id }, 'agent dispatch failed');
    }
  });

  ctx.bus.on('agent.chain.continued', async ({ channelId, triggerMessageId, agentIds }) => {
    const message = await chat.getMessage(triggerMessageId);
    if (!message || message.channelId !== channelId || message.deletedAt) return;
    await runner.continueChain(message, agentIds);
  });

  ctx.bus.on('agent.limit_pause.changed', async ({ pause }) => {
    if (pause.chat) await runner.markPaused(pause.runId, pause.status === 'pending' || pause.status === 'scheduled', pause.reason);
  });
  ctx.bus.on('agent.plan.changed', async ({ plan }) => {
    if (plan.chat) await runner.markPlanWaiting(plan.runId, plan.status === 'pending');
  });
  ctx.bus.on('agent.run.finished', async ({ runId, status, result, error }) => {
    await runner.finishOrphanReply(runId, { status, result, error });
  });

  ctx.bus.on('org.member.added', async ({ member }) => {
    await chat.ensureDefaults(member.orgId, member.userId);
  });

  registerRoutes(ctx, chat, runner, actions, choices);
  registerV3Routes(ctx, chat);
  registerDecisionRoutes(ctx, chat, chat.decisions, new DecisionTokens(ctx, chat));
  await registerAttachmentRoutes(ctx, chat.attachments);

  ctx.onProjectDelete(async (tx, project) => {
    await tx`UPDATE chat_channels SET project_id = NULL WHERE project_id = ${project.id}`;
  });

  let gcTimer: NodeJS.Timeout | null = null;
  let firstGc: NodeJS.Timeout | null = null;
  const timers: NodeJS.Timeout[] = [];
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(chatDashboard(ctx.db));
    ctx.services.optional('dashboard')?.register(chatChoicesDashboard(ctx.db, chat));
    ctx.services.optional('dashboard')?.register(chat.reminders.dashboard());
    ctx.services.optional('inbox')?.register(chat.reminders.inbox());

    let firing = false;
    const fire = () => {
      if (firing) return;
      firing = true;
      void chat.reminders
        .fireDue()
        .then((r) => r.length && ctx.log.info({ fired: r.length }, 'reminders fired'))
        .catch((err) => ctx.log.warn({ err }, 'reminders tick failed'))
        .finally(() => (firing = false));
    };
    let sweeping = false;
    const sweep = () => {
      if (sweeping) return;
      sweeping = true;
      chat.activity.sweep();
      void chat
        .sweepExpiredChannels()
        .then((c) => c.length && ctx.log.info({ archived: c.map((x) => x.id) }, 'temporary channels archived'))
        .catch((err) => ctx.log.warn({ err }, 'channel ttl sweep failed'))
        .finally(() => (sweeping = false));
    };
    timers.push(setInterval(fire, ctx.settings.reminderTickMs ?? REMINDER_TICK_MS));
    timers.push(setInterval(sweep, ctx.settings.ttlSweepMs ?? TTL_SWEEP_MS));
    timers.push(setTimeout(fire, 5_000), setTimeout(sweep, 60_000));
    for (const t of timers) t.unref();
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
    for (const t of timers) clearTimeout(t);
    await runner.cancelAll();
  });
}
