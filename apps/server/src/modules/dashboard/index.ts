import { z } from 'zod';
import type { DashboardContributor, DashboardData, DashboardService, Id, ProviderLimits } from '@hive/contracts';
import type { ModuleManifestInput } from '../../sdk.ts';
import { badRequest, sm, parseRequest } from '../../sdk.ts';
import { aggregate } from './aggregate.ts';
import { registerInbox } from './routes/index.ts';
import { viewerLocale } from './locale.ts';
import { dashboardSettings, type DashboardContext } from './settings.ts';

export const manifest = { id: 'dashboard', optional: false, requires: [], settings: dashboardSettings } satisfies ModuleManifestInput;

export async function register(ctx: DashboardContext): Promise<void> {
  const contributors = new Map<string, DashboardContributor>();
  const service: DashboardService = {
    register(c) {
      contributors.set(c.id, c);
    },
  };
  ctx.services.provide('dashboard', service);
  registerInbox(ctx, () => [...contributors.values()]);

  async function myLimits(userId: Id): Promise<ProviderLimits | null> {
    const providers = ctx.services.optional('providers');
    if (!providers) return null;
    const known = (await providers.latestLimits([userId], 'claude').catch(() => new Map<Id, ProviderLimits>())).get(userId);
    if (known && !known.stale) return known;
    const fresh = await Promise.race([providers.limits(userId, 'claude').catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 2500).unref())]);
    return fresh && fresh.windows.length ? fresh : (known ?? null);
  }

  ctx.app.get('/', { preHandler: ctx.auth.requireOrgRole('member') }, async (req): Promise<DashboardData> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const q = parseRequest(z.object({ projectId: z.string().uuid().optional() }), req.query);
    if (q.projectId) {
      const p = await ctx.identity.getProject(q.projectId);
      if (!p || p.orgId !== org.id) throw badRequest(sm('unknownProject'));
    }
    const query = { orgId: org.id, userId: user.id, role: org.role, projectId: q.projectId ?? null, locale: await viewerLocale(ctx, req, user.id) };
    const [merged, limits, team] = await Promise.all([
      aggregate([...contributors.values()], query, (id, err) => ctx.log.warn({ err, contributor: id }, 'dashboard contributor failed')),
      myLimits(user.id).catch(() => null),
      (async () => {
        const t = ctx.services.optional('team');
        if (!t) return null;
        const res = await t.limits(org.id, user.id).catch(() => null);
        if (!res) return null;
        const others = res.members.filter((m) => !m.me);
        const best = others.map((m) => m.available).filter((x): x is number => typeof x === 'number');
        return { visible: others.length, available: best.length ? Math.max(...best) : null };
      })(),
    ]);
    return { ...merged, limits, teamLimits: team, generatedAt: new Date().toISOString() };
  });
}
