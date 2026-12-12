import { GUIDE_AGENT_SLUG, isPermanentItem, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { MarketplaceServiceImpl } from './service.ts';

export function createGuideInstaller(ctx: ModuleContext, service: Pick<MarketplaceServiceImpl, 'orgIndex' | 'installWithPlan' | 'listAll' | 'update'>) {
  async function ownerOf(orgId: Id): Promise<Id | null> {
    const [installer] = await ctx.db<{ userId: Id }[]>`
      SELECT user_id FROM org_members WHERE org_id = ${orgId}
      ORDER BY (role = 'owner') DESC, (role = 'admin') DESC, joined_at LIMIT 1`;
    return installer?.userId ?? null;
  }

  async function ensure(orgId: Id): Promise<void> {
    if (!(await service.orgIndex(orgId)).has('agent', GUIDE_AGENT_SLUG)) return;
    const [installed] = await ctx.db<{ installedBy: Id | null }[]>`
      SELECT installed_by FROM installations WHERE org_id = ${orgId} AND kind = 'agent' AND slug = ${GUIDE_AGENT_SLUG}`;
    if (installed) return updatePermanent(orgId, installed.installedBy);
    const installer = await ownerOf(orgId);
    if (!installer) return;
    await service.installWithPlan({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG, actingUserId: installer });
    ctx.log.info({ orgId }, 'guide agent installed');
  }

  async function updatePermanent(orgId: Id, installedBy: Id | null): Promise<void> {
    const actingUserId = installedBy ?? (await ownerOf(orgId));
    if (!actingUserId) return;
    for (const item of await service.listAll({ orgId })) {
      if (!item.updateAvailable || !item.installed || !isPermanentItem(item)) continue;
      await service.update({ orgId, kind: item.kind, slug: item.slug, actingUserId });
      ctx.log.info({ orgId, kind: item.kind, slug: item.slug, version: item.latestVersion }, 'built-in item updated');
    }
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
