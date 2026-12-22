import { z } from 'zod';
import type { DashboardUsageResponse } from '@hive/contracts';
import { dashboardUsage } from '../usage.ts';
import type { InboxRoutes } from './access.ts';
import { parseRequest } from '../../../sdk.ts';

export function registerUsageRoute(rt: InboxRoutes): void {
  const { ctx, member } = rt;

  ctx.app.get('/usage', member, async (req): Promise<DashboardUsageResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { tzOffset } = parseRequest(
      z.object({
        tzOffset: z.coerce.number().int().min(-840).max(840).default(0),
      }),
      req.query,
    );
    return dashboardUsage(ctx.services.agents.usage, { orgId: org.id, userId: user.id, admin: org.role !== 'member', tzOffsetMin: tzOffset });
  });
}
