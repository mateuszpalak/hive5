import { GUIDE_AGENT_SLUG, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { MarketplaceServiceImpl } from './service.ts';

export function createGuideInstaller(ctx: ModuleContext, service: Pick<MarketplaceServiceImpl, 'orgIndex' | 'installWithPlan'>) {
  async function ensure(orgId: Id): Promise<void> {
    if (!(await service.orgIndex(orgId)).has('agent', GUIDE_AGENT_SLUG)) return;
    const [installed] = await ctx.db`SELECT 1 FROM installations WHERE org_id = ${orgId} AND kind = 'agent' AND slug = ${GUIDE_AGENT_SLUG}`;
    if (installed) return;
    const [installer] = await ctx.db<{ userId: Id }[]>`
      SELECT user_id FROM org_members WHERE org_id = ${orgId}
      ORDER BY (role = 'owner') DESC, (role = 'admin') DESC, joined_at LIMIT 1`;
    if (!installer) return;
    await service.installWithPlan({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG, actingUserId: installer.userId });
    ctx.log.info({ orgId }, 'guide agent installed');
  }

  async function ensureSafely(orgId: Id): Promise<void> {
    await ensure(orgId).catch((err: unknown) => ctx.log.warn({ err, orgId }, 'installing the guide agent failed'));
  }

  return {
    ensure: ensureSafely,
    async ensureAll(): Promise<void> {
      const orgs = await ctx.db<{ id: Id }[]>`SELECT id FROM orgs ORDER BY created_at`;
      for (const org of orgs) await ensureSafely(org.id);
    },
  };
}
