import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { chatDashboard } from './dashboard.ts';
import { ChatActions } from './actions.ts';
import { AgentRunner } from './agent-runner.ts';
import { registerAttachmentRoutes } from './attachment-routes.ts';
import { chatChoicesDashboard } from './decision-dashboard.ts';
import { registerDecisionRoutes } from './decision-routes.ts';
import { DecisionTokens } from './decision-tokens.ts';
import { ChatChoices } from './choices.ts';
import { registerRoutes } from './routes.ts';
import { Chat } from './service.ts';
import './types.ts';
import { registerV3Routes } from './v3-routes.ts';

/** D86: core module, always on (D60: everything writes to the chat) */
export const manifest = { id: 'chat', optional: false, requires: [] } satisfies ModuleManifestInput;

const ATTACHMENT_GC_INTERVAL_MS = 3600_000;
/** due reminders fire within this interval (HIVE_CHAT_REMINDER_TICK_MS) */
const REMINDER_TICK_MS = 20_000;
/** temporary channels past their TTL are archived within this interval (HIVE_CHAT_TTL_SWEEP_MS) */
const TTL_SWEEP_MS = 10 * 60_000;

/**
 * Chat module (PLAN §3): channels, DMs, threads, reactions, mentions, unread, search, agent turns
 * streamed into conversations, and the "Create a task from the conversation" / "Save to knowledge" actions.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const chat = new Chat(ctx);
  const runner = new AgentRunner(ctx, chat);
  const actions = new ChatActions(ctx, chat);
  const choices = new ChatChoices(ctx, chat);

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

  // F12: "Continue (+N)" on a braked agent chain; the runs it waited with start now
  ctx.bus.on('agent.chain.continued', async ({ channelId, triggerMessageId, agentIds }) => {
    const message = await chat.getMessage(triggerMessageId);
    if (!message || message.channelId !== channelId || message.deletedAt) return;
    await runner.continueChain(message, agentIds);
  });

  // F7: a run that outlived its chat turn (paused near the limit, then the server restarted) still
  // ends in the conversation: its streaming placeholder gets the result
  // F7: the reply of a paused run shows the pause, not "Writing a reply…"
  ctx.bus.on('agent.limit_pause.changed', async ({ pause }) => {
    if (pause.chat) await runner.markPaused(pause.runId, pause.status === 'pending' || pause.status === 'scheduled', pause.reason);
  });
  // PLQ-433: the reply of a run waiting on its plan says so, not "Writing a reply…"
  ctx.bus.on('agent.plan.changed', async ({ plan }) => {
    if (plan.chat) await runner.markPlanWaiting(plan.runId, plan.status === 'pending');
  });
  ctx.bus.on('agent.run.finished', async ({ runId, status, result, error }) => {
    await runner.finishOrphanReply(runId, { status, result, error });
  });

  // new org members join the default channels
  ctx.bus.on('org.member.added', async ({ member }) => {
    await chat.ensureDefaults(member.orgId, member.userId);
  });

  registerRoutes(ctx, chat, runner, actions, choices);
  registerV3Routes(ctx, chat);
  // PLQ-432: decision requests from scripts (`hive ask`) and the tokens they ask with
  registerDecisionRoutes(ctx, chat, chat.decisions, new DecisionTokens(ctx, chat));
  await registerAttachmentRoutes(ctx, chat.attachments);

  // PLQ-631 (D89): deleting an archived project: its channels stay, without the project
  ctx.onProjectDelete(async (tx, project) => {
    await tx`UPDATE chat_channels SET project_id = NULL WHERE project_id = ${project.id}`;
  });

  // unposted uploads expire, unreferenced blobs are swept
  let gcTimer: NodeJS.Timeout | null = null;
  let firstGc: NodeJS.Timeout | null = null;
  const timers: NodeJS.Timeout[] = [];
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(chatDashboard(ctx.db));
    // PLQ-432: open choice cards and decision requests addressed to the person (Dashboard, Inbox)
    ctx.services.optional('dashboard')?.register(chatChoicesDashboard(ctx.db, chat));
    // v3: reminders on the dashboard and in the inbox (PLAN §15.1 p.2, p.9)
    ctx.services.optional('dashboard')?.register(chat.reminders.dashboard());
    ctx.services.optional('inbox')?.register(chat.reminders.inbox());

    // v3: background work: fire due reminders, archive expired temporary channels, forget stale activity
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
    timers.push(setInterval(fire, ctx.config.modules.chatReminderTickMs ?? REMINDER_TICK_MS));
    timers.push(setInterval(sweep, ctx.config.modules.chatTtlSweepMs ?? TTL_SWEEP_MS));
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
