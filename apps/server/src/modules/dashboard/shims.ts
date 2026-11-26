import type { Id, IsoDate, Reminder, ReminderStatus, UsageReport } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

/**
 * Adapters to the optional v3 services of other modules (declared in packages/contracts):
 *
 *   - `ctx.services.chat.reminders`  (chat module, PLAN §15.1 p.2)
 *   - `ctx.services.agents.usage`    (agents module, PLAN §15.1 p.8)
 *
 * Both are optional: the dashboard falls back to its own queries when one is missing (a module
 * disabled, or an older implementation without the method).
 */

/** What the inbox needs from the reminders owner. */
export interface RemindersServiceShim {
  /** the person's reminders (only the owner ever sees them) */
  listForUser(input: { orgId: Id; userId: Id; statuses?: ReminderStatus[] }): Promise<Reminder[]>;
  get(input: { id: Id; userId: Id }): Promise<Reminder | null>;
  snooze(input: { id: Id; userId: Id; remindAt: IsoDate }): Promise<Reminder>;
  complete(input: { id: Id; userId: Id }): Promise<Reminder>;
}

/** What the „Koszt agentów” widget needs. `userId: null` = whole org (admins). */
export interface UsageReportShim {
  usageReport(input: { orgId: Id; userId: Id | null; from: IsoDate; to: IsoDate }): Promise<UsageReport>;
}

const isFn = (v: unknown): boolean => typeof v === 'function';

export function remindersService(ctx: Pick<ModuleContext, 'services'>): RemindersServiceShim | null {
  const c = ctx.services.optional('chat')?.reminders;
  if (!c || !isFn(c.list) || !isFn(c.get) || !isFn(c.snooze) || !isFn(c.complete)) return null;
  return {
    listForUser: ({ orgId, userId, statuses }) => c.list({ orgId, userId, ...(statuses ? { status: statuses } : {}), limit: 200 }),
    get: ({ id, userId }) => c.get(userId, id),
    snooze: ({ id, userId, remindAt }) => c.snooze(userId, id, remindAt),
    complete: ({ id, userId }) => c.complete(userId, id),
  };
}

/** Max agents per report (the widget shows the top ones). */
const TOP_AGENTS = 50;

export function usageService(ctx: Pick<ModuleContext, 'services'>): UsageReportShim | null {
  const svc = ctx.services.optional('agents')?.usage;
  if (!svc || !isFn(svc.report)) return null;
  return {
    usageReport: ({ orgId, userId, from, to }) => svc.report({ orgId, ...(userId ? { userId } : {}), from: new Date(from), to: new Date(to) }, { topAgents: TOP_AGENTS }),
  };
}
