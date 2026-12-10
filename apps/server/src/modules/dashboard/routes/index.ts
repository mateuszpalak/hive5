import type { DashboardContributor } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { inboxRoutes } from './access.ts';
import { registerConversationRoutes } from './conversation.ts';
import { registerInboxRoutes } from './inbox.ts';
import { registerReminderRoutes } from './reminders.ts';
import { registerUsageRoute } from './usage.ts';

const PRUNE_MS = 24 * 3600_000;

export function registerInbox(ctx: ModuleContext, dashboardContributors: () => DashboardContributor[]): void {
  const rt = inboxRoutes(ctx, dashboardContributors);
  const { repo } = rt;
  registerInboxRoutes(rt);
  registerConversationRoutes(rt);
  registerReminderRoutes(rt);

  ctx.bus.on('reminder.changed', (p) => repo.mirrorReminder(p.reminder, p.change === 'deleted'));
  ctx.bus.on('reminder.fired', (p) => repo.mirrorReminder(p.reminder));

  let timer: NodeJS.Timeout | null = null;
  ctx.onReady(() => {
    if (!ctx.config.modules.dashboardBackground) return;
    timer = setInterval(() => void repo.prune().catch((err: unknown) => ctx.log.warn({ err }, 'inbox state prune failed')), PRUNE_MS);
    timer.unref();
  });
  ctx.onClose(() => {
    if (timer) clearInterval(timer);
  });

  registerUsageRoute(rt);
}
