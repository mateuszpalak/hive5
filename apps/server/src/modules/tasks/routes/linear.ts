import type { Id } from '@hive/contracts';
import type { TaskRoutes } from './access.ts';

export function registerLinearRoutes(rt: TaskRoutes): void {
  const { app, auth, linear, member, admin } = rt;

  app.get('/linear/status', member, async (req) => ({ status: await linear.status(auth.org(req).id) }));

  app.post('/linear/sync', admin, async (req) => {
    const orgId: Id = auth.org(req).id;
    const result = await linear.syncOrg(orgId);
    return { result, status: await linear.status(orgId) };
  });
}
