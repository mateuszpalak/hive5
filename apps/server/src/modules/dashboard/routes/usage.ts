import { z } from 'zod';
import type { DashboardUsageResponse } from '@hive/contracts';
import { usageService } from '../shims.ts';
import { dashboardUsage } from '../usage.ts';
import type { InboxRoutes } from './access.ts';

export function registerUsageRoute(rt: InboxRoutes): void {
  const { ctx, member } = rt;

  ctx.app.get('/usage', member, async (req): Promise<DashboardUsageResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { tzOffset } = z
      .object({
        tzOffset: z.coerce.number().int().min(-840).max(840).default(0),
      })
      .parse(req.query);
    return dashboardUsage(
      { db: ctx.db, log: ctx.log, service: usageService(ctx) },
      {
        orgId: org.id,
        userId: user.id,
        admin: org.role !== 'member',
        tzOffsetMin: tzOffset,
      },
    );
  });
}
